
const shopifyFilesService = require('./shopifyFilesService');
const logger = require('../utils/logger');

/**
 * Builds and uploads the complete print-ready design manifest.
 */
async function storeDesignMetadata({
  shop,
  accessToken,
  designId,
  productId,
  variantId,
  selectedColor = '',
  selectedSize = '',

  frontDesign,
  backDesign,

  previewDesigns = {},
  originalImages = [],

  textConfiguration = [],
  logoReferences = [],

  frontMetadata = [],
  backMetadata = [],

  additionalMetadata = {}
}) {
  const createdAt = new Date().toISOString();

  const manifest = {
    schemaVersion: '2.0',

    designId,
    shop,

    order: {
      orderId: null,
      orderName: null,
      status: 'awaiting_order'
    },

    product: {
      productId: String(productId),
      variantId: String(variantId),
      selectedColor,
      selectedSize
    },

    assets: {
      artwork: {
        front: {
          fileId: frontDesign.fileId,
          url: frontDesign.url
        },
        back: {
          fileId: backDesign.fileId,
          url: backDesign.url
        }
      },

      preview: {
        front: previewDesigns.front || null,
        back: previewDesigns.back || null
      },

      originalImages: originalImages.map(function (image) {
        return {
          fileId: image.fileId,
          url: image.url,
          filename: image.filename,
          mimeType: image.mimeType,
          fileSize: image.fileSize,
          side: image.side
        };
      })
    },

    customization: {
      textConfiguration,
      logoReferences,

      frontElements: frontMetadata,
      backElements: backMetadata
    },

    printingInstructions: {
      front: {
        text: frontMetadata.filter(item => item.type === 'text'),
        images: frontMetadata.filter(item => item.type === 'image')
      },

      back: {
        text: backMetadata.filter(item => item.type === 'text'),
        images: backMetadata.filter(item => item.type === 'image')
      }
    },

    metadata: additionalMetadata,

    createdAt,
    updatedAt: createdAt
  };

  const jsonString = JSON.stringify(manifest, null, 2);
  const jsonBuffer = Buffer.from(jsonString, 'utf8');

  const filename = `design_${designId}_meta.json`;

  logger.info(
    `Uploading print-ready manifest for design ${designId} to Shopify Files...`
  );

  const fileResult =
    await shopifyFilesService.uploadBufferToShopifyFiles({
      shop,
      accessToken,
      buffer: jsonBuffer,
      filename,
      mimeType: 'application/json',
      resource: 'FILE',
      alt: `Print Ready Design Manifest [${designId}]`
    });

  return {
    manifestFileId: fileResult.id,
    manifestUrl: fileResult.url,
    manifest
  };
}

module.exports = {
  storeDesignMetadata
};
