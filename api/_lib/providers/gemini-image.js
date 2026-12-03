// Keyframe generation with Gemini image models (Nano Banana) via the Interactions API.
// Docs: aistudio.google.com/docs/image-generation (up to 14 reference images, response_format.image).
import { PROVIDER, geminiFetch, inlineImage, interactionError, outputContent } from './gemini.js';
import { ProviderError } from './errors.js';

const MAX_INLINE_BYTES = 14 * 1024 * 1024; // inline image budget per request (docs: ~14 MB raw)

/**
 * @param {object} o
 * @param {string} o.model
 * @param {string} o.prompt
 * @param {{label: string, urls: string[]}[]} o.refGroups — labelled reference image groups
 * @param {string} o.aspectRatio
 * @param {string} o.imageSize — '1K' | '2K' | '4K'
 * @returns {Promise<{ buffer: Buffer, mimeType: string, usedRefs: number, warnings: string[] }>}
 */
export async function generateImage({ model, prompt, refGroups = [], aspectRatio, imageSize }) {
  const input = [{ type: 'text', text: prompt }];
  const warnings = [];
  let total = 0;
  let usedRefs = 0;
  for (const group of refGroups) {
    const blocks = [];
    for (const url of group.urls) {
      const { block, bytes } = await inlineImage(url);
      if (total + bytes > MAX_INLINE_BYTES) {
        warnings.push(`Референс пропущен — превышен объём ${MAX_INLINE_BYTES / 1048576} MB: ${url}`);
        continue;
      }
      total += bytes;
      blocks.push(block);
    }
    if (blocks.length) {
      input.push({ type: 'text', text: group.label }, ...blocks);
      usedRefs += blocks.length;
    }
  }

  const interaction = await geminiFetch('/interactions', {
    method: 'POST',
    body: {
      model,
      input,
      response_format: { type: 'image', aspect_ratio: aspectRatio, image_size: imageSize },
      store: false,
    },
  });

  const image = outputContent(interaction).find((c) => c.type === 'image' && c.data);
  if (interaction.status !== 'completed' || !image) {
    throw new ProviderError(`${PROVIDER}: модель не вернула изображение — ${interactionError(interaction)}`, {
      provider: PROVIDER,
      retryable: interaction.status === 'incomplete',
    });
  }
  return {
    buffer: Buffer.from(image.data, 'base64'),
    mimeType: image.mime_type || 'image/jpeg',
    usedRefs,
    warnings,
  };
}
