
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


/**
 * Generate a custom logo / artwork from a user's written description using
 * Gemini Image generation.
 *
 * Accepts `prompt` (new customizer flow), `designPrompt`, `description`, or
 * the legacy `companyName` field. Returns an image data URL so the storefront
 * can add it to the existing Konva preview and upload-design pipeline.
 * Gemini's image output is requested on a plain white background; the
 * storefront's existing background-removal step should make it transparent.
 * API key remains server-side only.
 */
/**
 * Process a customer-uploaded image with Knockout.
 * Both effects are always derived from the original upload, in this order:
 * background removal, then faithful 2x upscaling.
 */
async function processImageEffect(req, res, next) {
  try {
    const file = req.file;
    if (!file || !file.buffer || !file.buffer.length) {
      return res.status(400).json({ success: false, error: 'Please upload an image first.' });
    }

    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowedTypes.includes(file.mimetype)) {
      return res.status(415).json({ success: false, error: 'Only PNG and JPG images are supported.' });
    }
    if (file.size > 5 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: 'Image must be 5 MB or smaller.' });
    }

    const background = String(req.body?.background || 'false') === 'true';
    const enhancement = String(req.body?.enhancement || 'false') === 'true';
    if (!background && !enhancement) {
      return res.status(400).json({ success: false, error: 'Select at least one image effect.' });
    }

    const apiKey = process.env.KNOCKOUT_API_KEY || process.env.KNOCKOUT_TOKEN;
    if (!apiKey) {
      return res.status(503).json({ success: false, error: 'Image processing is not configured. Please try again later.' });
    }

    const endpointBase = (process.env.KNOCKOUT_API_BASE_URL || 'https://useknockout--api.modal.run').replace(/\/$/, '');
    let outputBuffer = file.buffer;
    let outputMimeType = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;

    async function callKnockout(path, inputBuffer, inputMimeType, fields) {
      const form = new FormData();
      const extension = inputMimeType === 'image/png' ? 'png' : (inputMimeType === 'image/webp' ? 'webp' : 'jpg');
      form.append('file', new Blob([inputBuffer], { type: inputMimeType }), `customer-image.${extension}`);
      Object.entries(fields || {}).forEach(([key, value]) => form.append(key, String(value)));

      const response = await fetch(`${endpointBase}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(150000)
      });
      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const message = errorBody.error || errorBody.message || `Knockout returned ${response.status}.`;
        const error = new Error(message);
        error.status = response.status;
        error.requestId = errorBody.request_id;
        throw error;
      }
      const contentType = response.headers.get('content-type') || 'image/png';
      if (!contentType.startsWith('image/')) {
        throw new Error('Knockout returned an unexpected response format.');
      }
      return { buffer: Buffer.from(await response.arrayBuffer()), mimeType: contentType.split(';')[0] };
    }

    if (background) {
      const result = await callKnockout('/remove', outputBuffer, outputMimeType, { format: 'png' });
      outputBuffer = result.buffer;
      outputMimeType = result.mimeType;
    }

    if (enhancement) {
      const result = await callKnockout('/upscale', outputBuffer, outputMimeType, { scale: 2, model: 'swin2sr', format: 'png' });
      outputBuffer = result.buffer;
      outputMimeType = result.mimeType;
    }

    return res.status(200).json({
      success: true,
      imageDataUrl: `data:${outputMimeType};base64,${outputBuffer.toString('base64')}`,
      mimeType: outputMimeType,
      effects: { background, enhancement }
    });
  } catch (err) {
    logger.error('Knockout image effect failed:', {
      message: err.message,
      status: err.status,
      requestId: err.requestId
    });
    const status = err.status === 401 || err.status === 402 || err.status === 413 || err.status === 422 || err.status === 429
      ? err.status
      : (err.name === 'TimeoutError' || err.name === 'AbortError' ? 504 : 502);
    return res.status(status).json({
      success: false,
      error: status === 402
        ? 'Knockout plan/credits are not sufficient for this effect.'
        : status === 429
          ? 'Image processing is busy. Please wait a moment and try again.'
          : status === 504
            ? 'Image processing took too long. Please try again.'
            : (err.message || 'Image processing failed.'),
      requestId: err.requestId
    });
  }
}

async function generateLogo(req, res, next) {
  try {
    const body = req.body || {};

    // `companyName` remains supported for older storefront code.
    const userPrompt = String(
      body.prompt || body.designPrompt || body.description || body.companyName || ''
    ).trim();

    if (!userPrompt) {
      return res.status(400).json({
        success: false,
        error: 'Please describe the logo or design you want to generate.'
      });
    }

    if (userPrompt.length > 500) {
      return res.status(400).json({
        success: false,
        error: 'Your design description must be 500 characters or fewer.'
      });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        error: 'AI design generation is not configured yet. Please try again later.'
      });
    }

    const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image';

    const imagePrompt = [
      'Act as a senior brand identity designer and professional apparel-print graphic artist.',
      'Create ONE original, premium-quality, production-ready logo or graphic artwork that follows this exact user brief:',
      `"${userPrompt}".`,
      'Follow the brief closely. Do not replace the requested subject, style, wording, or key visual idea with an unrelated concept.',
      'The result must be a standalone logo/artwork asset, not a photograph, scene, product mockup, or marketing presentation.',
      'QUALITY REQUIREMENTS (mandatory): use high-resolution, crisp, clean vector-like contours; precise geometry; smooth curves; sharp details; balanced proportions; clean spacing; strong visual hierarchy; legible typography; and a polished professional finish.',
      'Use a deliberate, cohesive color palette with clear contrast. Avoid blurry, pixelated, noisy, muddy, distorted, unfinished, or overly complicated artwork.',
      'Keep all important artwork fully inside the canvas. Center the complete design on a square canvas and leave comfortable clear space around it so no part is cropped.',
      'BACKGROUND REQUIREMENT (mandatory): use a perfectly flat, uniform, pure white (#FFFFFF) background as a temporary removal matte. The background must contain absolutely no texture, pattern, gradient, scenery, shadows, glow, lighting effects, or decorative elements.',
      'Keep the artwork itself visually separate from the white background with clean, well-defined outer edges so the storefront can remove the background and create a transparent PNG before placing the design.',
      'Do not create a white canvas, white frame, white sticker border, drop shadow, or halo around the artwork. White areas that are genuinely part of the requested logo/artwork should remain part of the design and be clearly enclosed by the artwork.',
      'Do not show a T-shirt, jacket, hoodie, person, mannequin, room, product mockup, watermark, border, frame, packaging, or presentation board.',
      'Do not add any words, slogans, labels, signatures, or typography that the user did not request. If text is requested, reproduce the exact requested wording as accurately and legibly as possible; do not invent extra text.',
      'Final output: one centered, clean-edged, high-quality square artwork asset suitable for transparent-background placement and professional apparel printing.'
    ].join(' ');

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: imagePrompt }] }],
          generationConfig: {
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: {
              aspectRatio: '1:1',
              imageSize: '2K'
            }
          }
        }),
        signal: AbortSignal.timeout(90000)
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const providerMessage = data.error?.message || 'Gemini request failed';
      logger.error('Gemini custom design generation failed:', {
        status: response.status,
        message: providerMessage
      });

      return res.status(response.status >= 500 ? 502 : response.status).json({
        success: false,
        error: response.status === 429
          ? 'AI design generation is busy right now. Please wait a moment and try again.'
          : providerMessage
      });
    }

    const candidates = data.candidates || [];
    const parts = candidates[0]?.content?.parts || [];
    const imagePart = parts.find(part =>
      part.inlineData?.data && /^image\//i.test(part.inlineData.mimeType || '')
    );

    if (!imagePart) {
      const finishReason = candidates[0]?.finishReason;
      logger.warn('Gemini returned no image for custom design generation:', {
        finishReason: finishReason || 'unknown'
      });

      return res.status(502).json({
        success: false,
        error: 'Gemini could not create an image for that description. Please simplify your prompt and try again.'
      });
    }

    const mimeType = imagePart.inlineData.mimeType || 'image/png';
    const imageDataUrl = `data:${mimeType};base64,${imagePart.inlineData.data}`;

    logger.info('Gemini custom design generated successfully.', {
      model,
      promptLength: userPrompt.length,
      mimeType
    });

    return res.status(200).json({
      success: true,
      imageDataUrl,
      prompt: userPrompt,
      // Kept for compatibility with older code expecting this property.
      companyName: body.companyName ? String(body.companyName).trim() : undefined,
      mimeType,
      source: 'gemini'
    });
  } catch (err) {
    logger.error('Gemini custom design generation error:', {
      message: err.message,
      stack: err.stack
    });

    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return res.status(504).json({
        success: false,
        error: 'Design generation took too long. Please try again.'
      });
    }

    next(err);
  }
}

module.exports = {
  processImageEffect,
  generateLogo,
  uploadDesign,
  generateDesignId
};
