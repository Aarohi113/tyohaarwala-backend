
const crypto = require('crypto');

const {
  validatePngImage,
  dataUrlToBuffer,
  generateUniqueFilename
} = require('../utils/fileValidator');

const shopifyValidationService = require('../services/shopifyValidationService');
const shopifyFilesService = require('../services/shopifyFilesService');
const metadataStorageService = require('../services/metadataStorageService');

const { LINE_ITEM_PROPERTIES } = require('../config/constants');
const logger = require('../utils/logger');

/**
 * Generate unique design ID.
 */
function generateDesignId() {
  const dateStr = Date.now().toString(36);
  const randomStr = crypto.randomBytes(4).toString('hex');

  return `des_${dateStr}_${randomStr}`;
}

/**
 * Safely parse JSON fields from multipart form data.
 */
function parseJsonField(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  if (typeof value !== 'string') {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Get uploaded file buffer.
 */
function getFileBuffer(files, fieldName) {
  if (!files || !files[fieldName] || !files[fieldName][0]) {
    return null;
  }

  return files[fieldName][0].buffer;
}

/**
 * Upload PNG design to Shopify Files.
 */
async function uploadPng({
  shop,
  accessToken,
  buffer,
  designId,
  suffix,
  alt
}) {
  const validation = validatePngImage(buffer, suffix);

  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const filename = generateUniqueFilename(
    `design_${designId}_${suffix}`,
    'png'
  );

  return shopifyFilesService.uploadBufferToShopifyFiles({
    shop,
    accessToken,
    buffer,
    filename,
    mimeType: 'image/png',
    resource: 'IMAGE',
    alt: `${alt} [${designId}]`
  });
}

/**
 * Upload original customer image to Shopify Files.
 * Accepts PNG and JPEG.
 */
async function uploadOriginalImage({
  shop,
  accessToken,
  file,
  designId,
  index,
  side
}) {
  if (!file || !file.buffer || !file.buffer.length) {
    throw new Error(`Original ${side} image ${index + 1} is empty.`);
  }

  const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg'];

  if (!allowedTypes.includes(file.mimetype)) {
    throw new Error(
      `Unsupported original image format: ${file.mimetype}`
    );
  }

  const extension =
    file.mimetype === 'image/png' ? 'png' : 'jpg';

  const filename = generateUniqueFilename(
    `design_${designId}_${side}_original_${index + 1}`,
    extension
  );

  const result = await shopifyFilesService.uploadBufferToShopifyFiles({
    shop,
    accessToken,
    buffer: file.buffer,
    filename,
    mimeType: file.mimetype === 'image/jpg'
      ? 'image/jpeg'
      : file.mimetype,
    resource: 'IMAGE',
    alt: `Original customer uploaded ${side} image ${index + 1} [${designId}]`
  });

  return {
    fileId: result.id,
    url: result.url,
    filename: file.originalname || filename,
    mimeType: file.mimetype,
    fileSize: file.size,
    side
  };
}

/**
 * Controller: Upload complete custom design package.
 */
async function uploadDesign(req, res, next) {
  try {
    const shop = req.shop;
    const accessToken = req.shopifyAccessToken;
    const files = req.files || {};
    const body = req.body || {};

    // -----------------------------------------
    // 1. Extract required artwork images
    // -----------------------------------------

    let frontBuffer = getFileBuffer(files, 'frontImage');
    let backBuffer = getFileBuffer(files, 'backImage');

    // Keep backward compatibility with JSON data URLs.
    if (!frontBuffer && body.frontImage) {
      frontBuffer = dataUrlToBuffer(body.frontImage);
    }

    if (!backBuffer && body.backImage) {
      backBuffer = dataUrlToBuffer(body.backImage);
    }

    if (!frontBuffer) {
      return res.status(400).json({
        success: false,
        error: 'Missing front artwork image (frontImage).'
      });
    }

    if (!backBuffer) {
      return res.status(400).json({
        success: false,
        error: 'Missing back artwork image (backImage).'
      });
    }

    // -----------------------------------------
    // 2. Extract optional T-shirt preview images
    // -----------------------------------------

    const frontPreviewBuffer = getFileBuffer(files, 'frontPreview');
    const backPreviewBuffer = getFileBuffer(files, 'backPreview');

    // -----------------------------------------
    // 3. Validate PNG artwork and previews
    // -----------------------------------------

    const frontValidation = validatePngImage(
      frontBuffer,
      'Front Artwork'
    );

    if (!frontValidation.valid) {
      return res.status(400).json({
        success: false,
        error: frontValidation.error
      });
    }

    const backValidation = validatePngImage(
      backBuffer,
      'Back Artwork'
    );

    if (!backValidation.valid) {
      return res.status(400).json({
        success: false,
        error: backValidation.error
      });
    }

    if (frontPreviewBuffer) {
      const validation = validatePngImage(
        frontPreviewBuffer,
        'Front T-shirt Preview'
      );

      if (!validation.valid) {
        return res.status(400).json({
          success: false,
          error: validation.error
        });
      }
    }

    if (backPreviewBuffer) {
      const validation = validatePngImage(
        backPreviewBuffer,
        'Back T-shirt Preview'
      );

      if (!validation.valid) {
        return res.status(400).json({
          success: false,
          error: validation.error
        });
      }
    }

    // -----------------------------------------
    // 4. Extract product and design information
    // -----------------------------------------

    const {
      productId,
      variantId,
      selectedColor = '',
      selectedSize = ''
    } = body;

    if (!productId || !variantId) {
      return res.status(400).json({
        success: false,
        error: 'Both productId and variantId are required.'
      });
    }

    const parsedTextConfig = parseJsonField(
      body.textConfiguration,
      []
    );

    const parsedLogos = parseJsonField(
      body.logoReferences,
      []
    );

    const parsedAdditional = parseJsonField(
      body.additionalMetadata,
      {}
    );

    // -----------------------------------------
    // Quick Design Options
    // -----------------------------------------

    const allowedFrontPositions = ['left', 'right', 'center'];
    const allowedBackOptions = ['big', 'small', 'none'];
    const allowedPrintColours = ['auto', 'full', 'white', 'black'];

    const frontPosition = allowedFrontPositions.includes(body.frontPosition)
      ? body.frontPosition
      : 'center';

    const backPrintOption = allowedBackOptions.includes(body.backPrintOption)
      ? body.backPrintOption
      : 'big';

    const printColourMode = allowedPrintColours.includes(body.printColourMode)
      ? body.printColourMode
      : 'auto';

    const hasCompanyName =
      body.hasCompanyName === true ||
      body.hasCompanyName === 'true';

    const companyName = String(body.companyName || '')
      .trim()
      .slice(0, 100);

    // Save Quick Design options in metadata
    parsedAdditional.quickDesign = {
      frontPosition,
      backPrintOption,
      printColourMode,
      hasCompanyName,
      companyName: hasCompanyName ? companyName : ''
    };

    const frontMetadata = parseJsonField(
      body.frontMetadata,
      []
    );

    const backMetadata = parseJsonField(
      body.backMetadata,
      []
    );

    // -----------------------------------------
    // 5. Validate Shopify product and variant
    // -----------------------------------------

    const validationResult =
      await shopifyValidationService.validateProductAndVariant({
        shop,
        accessToken,
        productId,
        variantId
      });

    if (!validationResult.valid) {
      return res.status(400).json({
        success: false,
        error: `Invalid product or variant: ${validationResult.error}`
      });
    }

    // -----------------------------------------
    // 6. Generate design ID
    // -----------------------------------------

    const designId = generateDesignId();

    logger.info(
      `Processing complete design package [${designId}] for ${shop}`
    );

    // -----------------------------------------
    // 7. Upload transparent front/back artwork
    // -----------------------------------------

    const frontUploadResult = await uploadPng({
      shop,
      accessToken,
      buffer: frontBuffer,
      designId,
      suffix: 'front_artwork',
      alt: 'Front Print Artwork'
    });

    const backUploadResult = await uploadPng({
      shop,
      accessToken,
      buffer: backBuffer,
      designId,
      suffix: 'back_artwork',
      alt: 'Back Print Artwork'
    });

    // -----------------------------------------
    // 8. Upload full T-shirt previews
    // -----------------------------------------

    let frontPreviewResult = null;
    let backPreviewResult = null;

    if (frontPreviewBuffer) {
      frontPreviewResult = await uploadPng({
        shop,
        accessToken,
        buffer: frontPreviewBuffer,
        designId,
        suffix: 'front_preview',
        alt: 'Front T-shirt Preview'
      });
    }

    if (backPreviewBuffer) {
      backPreviewResult = await uploadPng({
        shop,
        accessToken,
        buffer: backPreviewBuffer,
        designId,
        suffix: 'back_preview',
        alt: 'Back T-shirt Preview'
      });
    }

    // -----------------------------------------
    // 9. Upload original customer images
    // -----------------------------------------

    const originalImageResults = [];

    const frontOriginalFiles = files.frontOriginalImages || [];
    const backOriginalFiles = files.backOriginalImages || [];

    const allOriginalFiles = [
      ...frontOriginalFiles.map(file => ({
        file,
        side: 'front'
      })),
      ...backOriginalFiles.map(file => ({
        file,
        side: 'back'
      }))
    ];

    for (let index = 0; index < allOriginalFiles.length; index++) {
      const item = allOriginalFiles[index];

      const uploaded = await uploadOriginalImage({
        shop,
        accessToken,
        file: item.file,
        designId,
        index,
        side: item.side
      });

      originalImageResults.push(uploaded);
    }

    // -----------------------------------------
    // 10. Build complete design package
    // -----------------------------------------

    const frontDesign = {
      fileId: frontUploadResult.id,
      url: frontUploadResult.url
    };

    const backDesign = {
      fileId: backUploadResult.id,
      url: backUploadResult.url
    };

    const previewDesigns = {
      front: frontPreviewResult
        ? {
          fileId: frontPreviewResult.id,
          url: frontPreviewResult.url
        }
        : null,

      back: backPreviewResult
        ? {
          fileId: backPreviewResult.id,
          url: backPreviewResult.url
        }
        : null
    };

    // -----------------------------------------
    // 11. Store complete metadata manifest
    // -----------------------------------------

    const metadataResult =
      await metadataStorageService.storeDesignMetadata({
        shop,
        accessToken,
        designId,
        productId,
        variantId,
        selectedColor,
        selectedSize,

        frontDesign,
        backDesign,

        previewDesigns,
        originalImages: originalImageResults,

        textConfiguration: parsedTextConfig,
        logoReferences: parsedLogos,

        frontMetadata,
        backMetadata,

        additionalMetadata: parsedAdditional
      });

    // -----------------------------------------
    // 12. Prepare Shopify cart properties
    // -----------------------------------------

    const cartProperties = {
      [LINE_ITEM_PROPERTIES.DESIGN_ID]: designId,
      [LINE_ITEM_PROPERTIES.FRONT_DESIGN_URL]: frontDesign.url,
      [LINE_ITEM_PROPERTIES.BACK_DESIGN_URL]: backDesign.url,
      [LINE_ITEM_PROPERTIES.COLOR]: selectedColor,
      [LINE_ITEM_PROPERTIES.SIZE]: selectedSize,
      [LINE_ITEM_PROPERTIES.META_URL]: metadataResult.manifestUrl
    };

    // Quick Design Shopify line item properties
    cartProperties['Front Position'] = frontPosition;
    cartProperties['Back Print'] = backPrintOption;
    cartProperties['Print Colour'] = printColourMode;
    cartProperties['Company Name Added'] = hasCompanyName ? 'Yes' : 'No';

    if (hasCompanyName && companyName) {
      cartProperties['Company Name'] = companyName;
    }

    // Add preview URLs when available.
    if (previewDesigns.front) {
      cartProperties['Front T-shirt Preview'] =
        previewDesigns.front.url;
    }

    if (previewDesigns.back) {
      cartProperties['Back T-shirt Preview'] =
        previewDesigns.back.url;
    }

    // -----------------------------------------
    // 13. Return complete upload response
    // -----------------------------------------

    logger.info(
      `Successfully completed design package [${designId}]`,
      {
        frontArtwork: frontDesign.url,
        backArtwork: backDesign.url,
        frontPreview: previewDesigns.front?.url || null,
        backPreview: previewDesigns.back?.url || null,
        originalImageCount: originalImageResults.length,
        metadataUrl: metadataResult.manifestUrl
      }
    );

    return res.status(200).json({
      success: true,
      designId,
      shop,
      variantId,

      frontDesign,
      backDesign,

      previewDesigns,
      originalImages: originalImageResults,

      metadata: {
        fileId: metadataResult.manifestFileId,
        url: metadataResult.manifestUrl
      },

      cartProperties
    });

  } catch (err) {
    logger.error('Design upload failed:', {
      message: err.message,
      stack: err.stack
    });

    next(err);
  }
}


/** Generate a logo image from a company name using Gemini Image generation.
 * Returns a data URL so the storefront can feed it into the existing preview
 * and upload-design pipeline. API key is server-side only.
 */
async function generateLogo(req, res, next) {
  try {
    const companyName = String((req.body || {}).companyName || '').trim();
    if (!companyName || companyName.length > 80) {
      return res.status(400).json({ success: false, error: 'Enter a company name (maximum 80 characters).' });
    }
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ success: false, error: 'Logo generation is not configured yet. Please try again later.' });
    }

    const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image';
    const prompt = [
      `Create one original, professional, print-ready brand logo for the company named exactly: "${companyName}".`,
      'Use a clean, memorable symbol and a simple brand wordmark. Spell the company name exactly as provided.',
      'Use a transparent background if supported; otherwise use a plain pure white background.',
      'No T-shirt, no mockup, no people, no watermark, no extra slogans, no presentation board.',
      'Centered square composition, crisp high contrast artwork suitable for printing on apparel.'
    ].join(' ');

    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K' } }
      }),
      signal: AbortSignal.timeout(90000)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      logger.error('Gemini logo generation failed:', { status: response.status, message: data.error?.message || 'Gemini request failed' });
      return res.status(response.status >= 500 ? 502 : response.status).json({ success: false, error: data.error?.message || 'Gemini could not generate the logo.' });
    }

    const parts = data.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find(part => part.inlineData?.data && /^image\//i.test(part.inlineData.mimeType || ''));
    if (!imagePart) {
      return res.status(502).json({ success: false, error: 'Gemini did not return a logo image. Please try another company name.' });
    }

    const mimeType = imagePart.inlineData.mimeType || 'image/png';
    const imageDataUrl = `data:${mimeType};base64,${imagePart.inlineData.data}`;
    return res.status(200).json({ success: true, imageDataUrl, companyName, source: 'gemini' });
  } catch (err) {
    logger.error('Gemini logo generation error:', { message: err.message, stack: err.stack });
    next(err);
  }
}

module.exports = {
  generateLogo,
  uploadDesign,
  generateDesignId
};
