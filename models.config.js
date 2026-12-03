// Model registry. Prices are editable ESTIMATES (USD), not billing truth.
// Adding a video model = adapter (if the provider is new) + one entry in `videoModels` (stage 3–4).

export const ASPECT_RATIOS = ['9:16', '1:1', '4:5', '16:9', '3:4'];
export const RESOLUTIONS = ['480p', '720p', '1080p'];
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

export const videoModels = []; // stage 3

export function getImageModel(id = keyframeDefaults.model) {
  return imageModels.find((m) => m.id === id) || imageModels[0];
}

export function estimateKeyframeCost({ model = keyframeDefaults.model, imageSize = keyframeDefaults.imageSize, refCount = 3 } = {}) {
  const m = getImageModel(model);
  return (m.pricePerImageUsd[imageSize] ?? m.pricePerImageUsd['2K']) + refCount * m.pricePerRefImageUsd;
}
