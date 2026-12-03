// Model registry. Prices are editable ESTIMATES (USD), not billing truth.
// Adding a video model = adapter (if the provider is new) + one entry in `videoModels` (stage 3–4).

export const ASPECT_RATIOS = ['9:16', '1:1', '4:5', '16:9', '3:4'];
export const RESOLUTIONS = ['360p', '480p', '720p', '1080p', '4k'];
export const ANGLES = ['front', 'side'];

/** Keyframe (start frame) image models — Gemini Interactions API. */
export const imageModels = [
  {
    id: 'gemini-nano-banana-2.1', // Nano Banana 2.1 — docs: aistudio.google.com/docs/image-generation
    label: 'Nano Banana 2.1',
    provider: 'gemini',
    aspectRatios: ['9:16', '1:1', '4:5', '16:9', '3:4', '2:3', '3:2', '4:3', '5:4'],
    imageSizes: ['1K', '2K', '4K'],
    // $30 / 1M output image tokens → per image; plus ~$0.002 input per reference image ($1.50 / 1M).
    pricePerImageUsd: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 },
    pricePerRefImageUsd: 0.002,
    maxRefImages: 14,
  },
];

export const keyframeDefaults = {
  model: process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-2.1',
  imageSize: '2K',
  maxExerciseImages: 4,
};

/**
 * Video models. `adapter` = file in api/_lib/providers, `queue` = concurrency group in the browser queue.
 * capabilities: durations {min,max | values, maxWithLastFrame}, aspectRatios, resolutions, supportsLastFrame,
 * supportsNativeEdit, supportsNoAudio, supportsNegativePrompt, pricePerSecondUsd (number or by resolution).
 */
export const videoModels = [
  {
    id: 'gemini-omni-1.2-flash', // docs: aistudio.google.com/docs/omni
    label: 'Gemini Omni Flash 1.2',
    fileSlug: 'omni-1.2',
    adapter: 'gemini-omni',
    queue: 'gemini-omni',
    capabilities: {
      modes: ['t2v', 'i2v', 'edit'],
      durations: { min: 3, max: 15, maxWithLastFrame: 10 }, // first+last frame: 3–10 s
      aspectRatios: ['9:16', '16:9'],
      resolutions: ['360p', '720p', '1080p', '4k'],
      supportsLastFrame: true,
      supportsNativeEdit: true, // Interactions API: previous_interaction_id
      supportsNoAudio: false, // always generates native audio
      supportsNegativePrompt: false, // negatives go into the prompt text
      maxRefImages: 6,
      // $12 / 1M output video tokens: 1,931 tok/s @360p, 5,792 @720p, 8,688 @1080p, 17,376 @4K
      pricePerSecondUsd: { '360p': 0.023, '720p': 0.07, '1080p': 0.104, '4k': 0.209 },
      fixedPriceUsd: 0.003, // input image/text tokens
    },
  },
];

export function getVideoModel(id) {
  return videoModels.find((m) => m.id === id) || null;
}

export function getImageModel(id = keyframeDefaults.model) {
  return imageModels.find((m) => m.id === id) || imageModels[0];
}

export function estimateKeyframeCost({ model = keyframeDefaults.model, imageSize = keyframeDefaults.imageSize, refCount = 3 } = {}) {
  const m = getImageModel(model);
  return (m.pricePerImageUsd[imageSize] ?? m.pricePerImageUsd['2K']) + refCount * m.pricePerRefImageUsd;
}
