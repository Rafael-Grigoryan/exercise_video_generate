// Model registry. Prices are editable ESTIMATES (USD), not billing truth.
// Adding a video model = adapter (if the provider is new) + one entry in `videoModels` (stage 3–4).

export const ASPECT_RATIOS = ['9:16', '1:1', '4:5', '16:9', '3:4'];
export const RESOLUTIONS = ['360p', '480p', '720p', '1080p', '2k', '4k'];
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
 * capabilities: durations {min,max | values, maxWithLastFrame}, aspectRatios (text-to-video), aspectFromKeyframe
 * (image-to-video output follows the keyframe's aspect ratio, so any keyframe ratio works), resolutions,
 * supportsLastFrame, supportsNativeEdit, supportsNoAudio, supportsAudio, supportsNegativePrompt, maxRefImages,
 * pricePerSecondUsd (number or by resolution), fixedPriceUsd.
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
      // Native edit (previous_interaction_id): source video ≤ 15 s; the previous video counts as input
      // ($1.50 / 1M tokens, assumed ≈ the output token rate per second).
      maxEditDurationS: 15,
      editInputPricePerSecondUsd: { '360p': 0.003, '720p': 0.009, '1080p': 0.013, '4k': 0.026 },
    },
  },
  {
    id: 'minimax/minimax-h3', // Vercel AI Gateway; docs: vercel.com/docs/ai-gateway/modalities/video-generation
    label: 'MiniMax H3',
    fileSlug: 'minimax-h3',
    adapter: 'ai-gateway',
    queue: 'ai-gateway',
    gateway: {
      providerKey: 'minimax',
      // Model page: "H3 currently only supports 2K" (the modality page also lists 768P — not offered until confirmed).
      resolutionOption: { '2k': '2K' },
      providerOptions: { aigcWatermark: false },
    },
    capabilities: {
      modes: ['t2v', 'i2v'],
      durations: { min: 4, max: 15 },
      aspectRatios: ['9:16', '1:1', '16:9', '3:4'], // also 4:3, 21:9 (not used by the app)
      aspectFromKeyframe: true, // i2v: output follows the frame image; aspectRatio is ignored
      resolutions: ['2k'],
      supportsLastFrame: true, // frameImages first_frame + last_frame
      supportsNativeEdit: false,
      supportsNoAudio: true, // MiniMax API has no audio parameter; the actual track is detected after download
      supportsAudio: false,
      supportsNegativePrompt: false,
      maxRefImages: 9, // t2v: inputReferences ("Image 1", "Image 2", …)
      pricePerSecondUsd: 0.08, // AI Gateway: "from $0.08/s" — estimate
    },
  },
  {
    id: 'kling/v4/flash', // fal.ai queue; docs: fal.ai/models/kling/v4/flash/image-to-video/llms.txt
    label: 'Kling 4.0 Flash',
    fileSlug: 'kling-4-flash',
    adapter: 'fal',
    queue: 'fal',
    fal: { i2v: 'kling/v4/flash/image-to-video', t2v: 'kling/v4/flash/text-to-video' },
    capabilities: {
      modes: ['t2v', 'i2v'],
      durations: { min: 3, max: 20 },
      aspectRatios: ['9:16', '1:1', '16:9', '3:4'], // t2v; also 4:3, 21:9
      aspectFromKeyframe: true, // i2v has no aspect_ratio input — follows start_image (0.4–2.5)
      resolutions: ['720p'], // "Flash is 720p only"
      supportsLastFrame: false, // "Flash does not take an end frame"
      supportsNativeEdit: false,
      supportsNoAudio: false, // tagged "audio", no audio switch in the API
      supportsNegativePrompt: false,
      maxRefImages: 0,
      pricePerSecondUsd: 0.094, // fal: $0.094/s at 720p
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
