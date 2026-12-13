
const express = require('express');
const router = express.Router();
const multer = require('multer');

const designController = require('../controllers/designController');
const verifyAppProxy = require('../middleware/verifyAppProxy');
const { proxyRateLimiter } = require('../middleware/rateLimiter');
const { UPLOAD_LIMITS } = require('../config/constants');

// Memory storage for uploaded design files
const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: UPLOAD_LIMITS.MAX_FILE_SIZE_BYTES,
    files: 14,
    fields: 20
  },

  fileFilter: (req, file, callback) => {
    const allowedTypes = [
      'image/png',
      'image/jpeg',
      'image/jpg'
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error(`Unsupported file type: ${file.mimetype}`)
      );
    }

    callback(null, true);
  }
});

// Single image upload for customer-facing Knockout effects.
const uploadEffectImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5 },
  fileFilter: (req, file, callback) => {
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(file.mimetype)) {
      return callback(new Error(`Unsupported file type: ${file.mimetype}`));
    }
    callback(null, true);
  }
}).single('file');

// Accept all design package images
const uploadFields = upload.fields([
  // Transparent print artwork
  { name: 'frontImage', maxCount: 1 },
  { name: 'backImage', maxCount: 1 },

  // Complete T-shirt previews
  { name: 'frontPreview', maxCount: 1 },
  { name: 'backPreview', maxCount: 1 },

  // Original customer-uploaded images
  { name: 'frontOriginalImages', maxCount: 5 },
  { name: 'backOriginalImages', maxCount: 5 }
]);

/**
 * Shopify App Proxy design upload endpoint.
 *
 * Storefront:
 * POST /apps/product-designer/upload-design
 *
 * Backend:
 * POST /api/proxy/upload-design
 */
router.post(
  '/image-effect',
  proxyRateLimiter,
  verifyAppProxy,
  uploadEffectImage,
  designController.processImageEffect
);

router.post(
  '/generate-logo',
  proxyRateLimiter,
  verifyAppProxy,
  designController.generateLogo
);

router.post(
  ['/upload-design', '/'],
  proxyRateLimiter,
  verifyAppProxy,
  uploadFields,
  designController.uploadDesign
);

module.exports = router;
