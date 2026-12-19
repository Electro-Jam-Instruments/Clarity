// ImageHelper.js - Utility functions for image paste operations

import { logger } from '@shared/utils/logging/logger.js';

// Claude API limits
const CLAUDE_MAX_BASE64_SIZE = 4 * 1024 * 1024; // ~4MB base64 (safe threshold, accounts for encoding overhead)
const CLAUDE_MAX_DIMENSION = 8000; // 8000px max dimension
const JPEG_QUALITY = 0.85;

/**
 * Format bytes to human-readable file size
 * @param {number} bytes - File size in bytes
 * @returns {string} Formatted size (e.g., "2.5 MB")
 */
function formatFileSize(bytes) {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * Check if an image has transparency by drawing to canvas and checking alpha channel
 * @param {HTMLImageElement} img - Loaded image element
 * @returns {boolean} True if image has any transparent pixels
 */
function checkImageHasTransparency(img) {
  // Only PNG and WebP can have transparency
  // For performance, just check a sample of pixels
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  // Use small sample size for performance
  const sampleSize = Math.min(100, img.width, img.height);
  canvas.width = sampleSize;
  canvas.height = sampleSize;

  ctx.drawImage(img, 0, 0, sampleSize, sampleSize);

  try {
    const imageData = ctx.getImageData(0, 0, sampleSize, sampleSize);
    const data = imageData.data;

    // Check alpha channel (every 4th byte starting at index 3)
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) {
        return true; // Found transparent pixel
      }
    }
  } catch (e) {
    // Canvas tainted or other error - assume no transparency
    logger.warn('image_processing.transparency', 'Could not check transparency', { error: e.message });
  }

  return false;
}

/**
 * Load a base64 image into an HTMLImageElement
 * @param {string} base64Data - Base64 encoded image data (without data URL prefix)
 * @param {string} mediaType - MIME type (e.g., 'image/png')
 * @returns {Promise<HTMLImageElement>} Loaded image element
 */
function loadImageFromBase64(base64Data, mediaType) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = `data:${mediaType};base64,${base64Data}`;
  });
}

/**
 * Calculate new dimensions to fit within max size while maintaining aspect ratio
 * @param {number} width - Original width
 * @param {number} height - Original height
 * @param {number} maxDimension - Maximum allowed dimension
 * @returns {{ width: number, height: number }} New dimensions
 */
function calculateScaledDimensions(width, height, maxDimension) {
  if (width <= maxDimension && height <= maxDimension) {
    return { width, height };
  }

  const aspectRatio = width / height;

  if (width > height) {
    return {
      width: maxDimension,
      height: Math.round(maxDimension / aspectRatio)
    };
  } else {
    return {
      width: Math.round(maxDimension * aspectRatio),
      height: maxDimension
    };
  }
}

/**
 * Resize an image using canvas
 * @param {HTMLImageElement} img - Loaded image element
 * @param {number} newWidth - Target width
 * @param {number} newHeight - Target height
 * @param {string} outputFormat - Output MIME type ('image/jpeg' or 'image/png')
 * @param {number} quality - JPEG quality (0-1), ignored for PNG
 * @returns {string} Base64 encoded resized image (without data URL prefix)
 */
function resizeImageWithCanvas(img, newWidth, newHeight, outputFormat, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = newWidth;
  canvas.height = newHeight;

  const ctx = canvas.getContext('2d');

  // Use better quality scaling
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // For JPEG, fill with white background (no transparency support)
  if (outputFormat === 'image/jpeg') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, newWidth, newHeight);
  }

  ctx.drawImage(img, 0, 0, newWidth, newHeight);

  // Export to base64
  const dataUrl = canvas.toDataURL(outputFormat, quality);

  // Extract base64 data (remove "data:image/...;base64," prefix)
  return dataUrl.split(',')[1];
}

/**
 * Get the size in bytes of a base64 string
 * @param {string} base64 - Base64 encoded string
 * @returns {number} Size in bytes
 */
function getBase64Size(base64) {
  // Base64 encodes 3 bytes into 4 characters
  // Account for padding (= characters)
  const padding = (base64.match(/=/g) || []).length;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * Resize an image if it exceeds Claude API limits
 * Only resizes when necessary (>4MB base64 or >8000px dimension)
 * Preserves PNG for transparent images, converts to JPEG otherwise
 *
 * @param {string} base64Data - Base64 encoded image data (without data URL prefix)
 * @param {string} mediaType - MIME type (e.g., 'image/png')
 * @returns {Promise<{ data: string, media_type: string, wasResized: boolean }>}
 */
async function resizeImageIfNeeded(base64Data, mediaType) {
  const originalSize = getBase64Size(base64Data);

  // Load image to check dimensions
  let img;
  try {
    img = await loadImageFromBase64(base64Data, mediaType);
  } catch (e) {
    logger.error('image_processing.resize', 'Failed to load image for resize check', { error: e.message });
    // Return original if we can't load it
    return { data: base64Data, media_type: mediaType, wasResized: false };
  }

  const { width, height } = img;
  const maxDimension = Math.max(width, height);

  // Check if resize is needed
  const needsSizeReduction = originalSize > CLAUDE_MAX_BASE64_SIZE;
  const needsDimensionReduction = maxDimension > CLAUDE_MAX_DIMENSION;

  if (!needsSizeReduction && !needsDimensionReduction) {
    // Image is within limits, return as-is
    return { data: base64Data, media_type: mediaType, wasResized: false };
  }

  logger.info('image_processing.resize', 'Image needs resize', {
    originalSize: formatFileSize(originalSize),
    dimensions: `${width}x${height}`,
    needsSizeReduction,
    needsDimensionReduction
  });

  // Determine output format based on transparency
  const hasTransparency = (mediaType === 'image/png' || mediaType === 'image/webp')
    && checkImageHasTransparency(img);
  const outputFormat = hasTransparency ? 'image/png' : 'image/jpeg';

  // Calculate target dimensions
  let targetMaxDimension = maxDimension;

  // If dimensions exceed limit, cap at max
  if (needsDimensionReduction) {
    targetMaxDimension = CLAUDE_MAX_DIMENSION;
  }

  // If size is too large but dimensions are OK, start with a more aggressive reduction
  // This handles cases where image is under 8000px but still way over 4MB
  if (needsSizeReduction && !needsDimensionReduction) {
    // Estimate how much we need to reduce based on size ratio
    // Base64 size is roughly proportional to pixel area
    const sizeRatio = originalSize / CLAUDE_MAX_BASE64_SIZE;
    // Area needs to reduce by sizeRatio, so dimension reduces by sqrt
    const dimensionReductionNeeded = Math.sqrt(sizeRatio);
    targetMaxDimension = Math.floor(maxDimension / dimensionReductionNeeded);

    logger.info('image_processing.resize', 'Size-only reduction - starting smaller', {
      sizeRatio: sizeRatio.toFixed(2),
      dimensionReduction: dimensionReductionNeeded.toFixed(2),
      startingDimension: targetMaxDimension
    });
  }

  // If size is too large, we may need to scale down further
  // Start with current target and iterate if needed
  let attempts = 0;
  const maxAttempts = 5;
  let resizedData = base64Data;
  let currentDimension = targetMaxDimension;

  while (attempts < maxAttempts) {
    const newDimensions = calculateScaledDimensions(width, height, currentDimension);

    resizedData = resizeImageWithCanvas(
      img,
      newDimensions.width,
      newDimensions.height,
      outputFormat,
      JPEG_QUALITY
    );

    const newSize = getBase64Size(resizedData);

    logger.info('image_processing.resize', 'Resize attempt', {
      attempt: attempts + 1,
      dimensions: `${newDimensions.width}x${newDimensions.height}`,
      size: formatFileSize(newSize),
      format: outputFormat
    });

    if (newSize <= CLAUDE_MAX_BASE64_SIZE) {
      // Success - size is now within limits
      logger.info('image_processing.resize', 'Resize successful', {
        originalSize: formatFileSize(originalSize),
        newSize: formatFileSize(newSize),
        reduction: `${Math.round((1 - newSize / originalSize) * 100)}%`
      });

      return {
        data: resizedData,
        media_type: outputFormat,
        wasResized: true
      };
    }

    // Still too large, reduce dimensions further
    // Reduce by ~30% each iteration
    currentDimension = Math.floor(currentDimension * 0.7);

    // Don't go below a reasonable minimum
    if (currentDimension < 200) {
      logger.warn('image_processing.resize', 'Cannot reduce image size enough');
      break;
    }

    attempts++;
  }

  // Failed to get image under size limit
  const finalSize = getBase64Size(resizedData);
  logger.error('image_processing.resize', 'Failed to resize image below API limit', {
    finalSize: formatFileSize(finalSize),
    limit: formatFileSize(CLAUDE_MAX_BASE64_SIZE),
    attempts: maxAttempts
  });

  // Return error instead of oversized image
  throw new Error(
    `Image is too large (${formatFileSize(finalSize)}) and could not be reduced below the ${formatFileSize(CLAUDE_MAX_BASE64_SIZE)} API limit. ` +
    `Please try a smaller image or reduce the image size before pasting.`
  );
}

// Max total payload we allow in a SINGLE outbound ACP prompt. One JSON-RPC line
// much larger than this can choke the agent's stdin reader and kill the session
// (the "session died sending several images" bug). When a send exceeds this we
// split it into sequential prompts (see splitContentBlocksBySize + the
// CopilotSessionUI send handler). The server tolerates large INCOMING frames now
// too (ACPClient), but bounding what WE send avoids relying on the agent's limit.
// Tunable; ~4MB comfortably holds one max-size image (each image is already
// capped at ~4MB base64 by processContentBlocksForSend) plus text.
export const MAX_PROMPT_BYTES = 4 * 1024 * 1024;

// Approximate on-the-wire size of a content block (the base64 image payload
// dominates; text is negligible but counted).
function contentBlockSize(block) {
  if (typeof block === 'string') return block.length;
  if (block?.type === 'image') return (block.source?.data || '').length;
  if (block?.type === 'text') return (block.text || '').length;
  return 0;
}

/**
 * Split a content-block array into sequential groups each within maxBytes, so a
 * large multi-image prompt is sent as several back-to-back messages instead of
 * one oversized JSON-RPC line. Text blocks ride with the FIRST group; images are
 * packed greedily. An image larger than maxBytes alone still gets its own group
 * (can't split an image further). Returns a single group unchanged when the
 * whole payload already fits.
 * @param {Array|string} blocks
 * @param {number} maxBytes
 * @returns {Array<Array|string>} one or more send groups, in order
 */
export function splitContentBlocksBySize(blocks, maxBytes = MAX_PROMPT_BYTES) {
  if (!Array.isArray(blocks)) return [blocks];
  const total = blocks.reduce((n, b) => n + contentBlockSize(b), 0);
  if (total <= maxBytes) return [blocks];

  const textBlocks = blocks.filter(b => b?.type === 'text' || typeof b === 'string');
  const imageBlocks = blocks.filter(b => b?.type === 'image');

  const groups = [];
  let current = [...textBlocks];
  let currentSize = current.reduce((n, b) => n + contentBlockSize(b), 0);

  for (const img of imageBlocks) {
    const size = contentBlockSize(img);
    const groupHasImage = current.some(b => b?.type === 'image');
    if (groupHasImage && currentSize + size > maxBytes) {
      groups.push(current);
      current = [];
      currentSize = 0;
    }
    current.push(img);
    currentSize += size;
  }
  if (current.length > 0) groups.push(current);
  return groups.length > 0 ? groups : [blocks];
}

/**
 * Process an array of content blocks, resizing any images that exceed limits
 * @param {Array} contentBlocks - Array of content blocks (text and image)
 * @returns {Promise<Array>} Processed content blocks with resized images
 */
export async function processContentBlocksForSend(contentBlocks) {
  if (!Array.isArray(contentBlocks)) {
    logger.debug('image_processing.base64', 'processContentBlocksForSend: Not an array, returning as-is');
    return contentBlocks;
  }

  logger.info('image_processing.base64', 'processContentBlocksForSend: Processing blocks', { blockCount: contentBlocks.length });

  const processed = await Promise.all(contentBlocks.map(async (block, index) => {
    if (block.type !== 'image') {
      logger.debug('image_processing.base64', 'Block is not an image, skipping', { index, blockType: block.type });
      return block;
    }

    // Handle URL-type images by converting to base64
    if (block.source?.type === 'url') {
      logger.info('image_processing.base64', 'URL-type image detected, converting to base64', {
        index,
        url: block.source?.url
      });

      try {
        // Fetch the image from URL
        const response = await fetch(block.source.url);
        if (!response.ok) {
          logger.error('image_processing.base64', 'Failed to fetch image from URL', {
            status: response.status,
            statusText: response.statusText
          });
          return block; // Return original block if fetch fails
        }

        const blob = await response.blob();
        const mediaType = blob.type || 'image/jpeg'; // Default to jpeg if type unknown

        // Convert blob to base64
        const base64Data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            // Extract base64 data (remove data URL prefix)
            const base64 = reader.result.split(',')[1];
            resolve(base64);
          };
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });

        logger.info('image_processing.base64', 'Converted URL to base64', {
          index,
          originalUrl: block.source.url,
          mediaType,
          base64Length: base64Data.length,
          size: formatFileSize(getBase64Size(base64Data))
        });

        // Update block to base64 type so it goes through resize logic
        block = {
          type: 'image',
          source: {
            type: 'base64',
            media_type: mediaType,
            data: base64Data
          }
        };
      } catch (error) {
        logger.error('image_processing.base64', 'Error converting URL image to base64', { error: error.message });
        return block; // Return original block if conversion fails
      }
    }

    // Skip non-base64 images that aren't URLs
    if (block.source?.type !== 'base64') {
      logger.debug('image_processing.base64', 'Not base64 or URL image, skipping', {
        index,
        sourceType: block.source?.type
      });
      return block;
    }

    const originalSize = getBase64Size(block.source.data);
    logger.info('image_processing.base64', 'Processing base64 image', {
      index,
      media_type: block.source.media_type,
      originalSize: formatFileSize(originalSize),
      dataLength: block.source.data.length
    });

    const { data, media_type, wasResized } = await resizeImageIfNeeded(
      block.source.data,
      block.source.media_type
    );

    if (!wasResized) {
      logger.debug('image_processing.base64', 'Image NOT resized (within limits)', { index });
      return block;
    }

    const newSize = getBase64Size(data);
    logger.info('image_processing.base64', 'Image WAS resized', {
      index,
      originalSize: formatFileSize(originalSize),
      newSize: formatFileSize(newSize),
      reduction: `${Math.round((1 - newSize / originalSize) * 100)}%`,
      media_type: media_type
    });

    // Return updated block with resized image
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: media_type,
        data: data
      }
    };
  }));

  logger.info('image_processing.base64', 'processContentBlocksForSend: Processing complete');
  return processed;
}

/**
 * Content blocks without their images, for an agent that takes none. The same
 * array when there are no images.
 * @param {Array<{type: string}>} blocks
 */
export function withoutImages(blocks) {
  if (!Array.isArray(blocks) || !blocks.some(b => b?.type === 'image')) return blocks;
  return blocks.filter(b => b?.type !== 'image');
}