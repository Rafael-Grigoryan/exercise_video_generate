// Gemini Omni Flash video adapter (Interactions API). Docs: aistudio.google.com/docs/omni
// - image_to_video: first frame (+ optional last frame, 3–10 s) as image inputs; roles described in text.
// - Async: background=true + polling GET /interactions/{id}. Docs list background execution for standard
//   Gemini models only, so if the API rejects it for Omni we fall back to a synchronous call
//   (fits in the 300 s function limit) with delivery="uri".
// - Omni always generates native audio; negatives go into the prompt text.
import { PROVIDER, geminiFetch, inlineImage, interactionError, outputContent } from './gemini.js';
import { ProviderError } from './errors.js';

let backgroundSupported = process.env.OMNI_BACKGROUND !== 'false';

function frameText({ hasLast }) {
  return hasLast
    ? 'The first image is the first frame of the video and the second image is the last frame. They show the same pose, so the clip starts and ends identically and loops seamlessly. Keep the person, outfit, equipment, background and camera exactly as in these frames.'
    : 'The image is the first frame of the video. Keep the person, outfit, equipment, background and camera exactly as in this frame.';
}

function responseFormat(params, { uri }) {
  const rf = {
    type: 'video',
    aspect_ratio: params.aspectRatio,
    duration: `${params.duration}s`,
    resolution: params.resolution,
  };
  if (uri) rf.delivery = 'uri';
  return rf;
}

function extractVideo(interaction) {
  const v = outputContent(interaction).find((c) => c.type === 'video' && (c.data || c.uri));
  if (!v) return null;
  return { mimeType: v.mime_type || 'video/mp4', base64: v.data || null, url: v.data ? null : v.uri };
}

async function create(body) {
  const sync = !backgroundSupported;
  const req = { ...body, store: true, ...(sync ? {} : { background: true }) };
  if (sync) req.response_format = { ...req.response_format, delivery: 'uri' };
  try {
    return await geminiFetch('/interactions', { method: 'POST', body: req, timeoutMs: sync ? 280_000 : 60_000 });
  } catch (e) {
    if (!sync && e.status === 400 && /background/i.test(e.message)) {
      backgroundSupported = false; // remember for this instance and retry synchronously
      return create(body);
    }
    throw e;
  }
}

function toResult(interaction) {
  if (interaction.status === 'completed') {
    const video = extractVideo(interaction);
    if (!video) throw new ProviderError(`${PROVIDER}: в ответе нет видео — ${interactionError(interaction)}`, { provider: PROVIDER });
    return { taskId: interaction.id, done: true, video };
  }
  if (['failed', 'cancelled', 'incomplete'].includes(interaction.status)) {
    throw new ProviderError(`${PROVIDER}: генерация не удалась — ${interactionError(interaction)}`, { provider: PROVIDER });
  }
  return { taskId: interaction.id, done: false };
}

/**
 * @returns {{ taskId: string, done: boolean, video?: {mimeType, base64?, url?}, meta: object, sentPrompt: string }}
 */
export async function submit({ model, mode, prompt, keyframeUrl, lastFrameUrl, refImages = [], params }) {
  const input = [];
  let text = prompt;
  if (mode === 'i2v') {
    if (!keyframeUrl) throw new ProviderError('Нет ключевого кадра для image-to-video');
    input.push((await inlineImage(keyframeUrl)).block);
    if (lastFrameUrl) input.push((await inlineImage(lastFrameUrl)).block);
    text = `${frameText({ hasLast: Boolean(lastFrameUrl) })}\n\n${prompt}`;
  } else if (refImages.length) {
    for (const url of refImages.slice(0, 6)) input.push((await inlineImage(url)).block);
    text = `The reference images show the trainer and the studio to use. ${prompt}`;
  }
  input.push({ type: 'text', text });

  const interaction = await create({ model, input, response_format: responseFormat(params, { uri: false }) });
  return { ...toResult(interaction), meta: { interactionId: interaction.id, background: backgroundSupported }, sentPrompt: text };
}

/** One poll. @returns {{ state: 'processing'|'done'|'failed', video?, error? }} */
export async function status(taskId) {
  const interaction = await geminiFetch(`/interactions/${encodeURIComponent(taskId)}`, { timeoutMs: 120_000 });
  try {
    const r = toResult(interaction);
    return r.done ? { state: 'done', video: r.video } : { state: 'processing' };
  } catch (e) {
    return { state: 'failed', error: e.message };
  }
}

export async function cancel(taskId) {
  await geminiFetch(`/interactions/${encodeURIComponent(taskId)}/cancel`, { method: 'POST', body: {}, timeoutMs: 15_000 });
}

/** Headers needed to download a provider-hosted video URL. */
export function downloadHeaders() {
  return { 'x-goog-api-key': process.env.GEMINI_API_KEY || '' };
}

/**
 * Native conversational edit: continues the stored interaction of the previous video (previous_interaction_id).
 * The model keeps what the instruction does not mention. Same response_format as the source video
 * (without a duration Omni defaults to 10 s).
 */
export async function edit({ model, previousInteractionId, prompt, params }) {
  if (!previousInteractionId) throw new ProviderError('Нет interaction исходного видео для нативной правки', { provider: PROVIDER });
  const interaction = await create({
    model,
    previous_interaction_id: previousInteractionId,
    input: [{ type: 'text', text: prompt }],
    response_format: responseFormat(params, { uri: false }),
  });
  return { ...toResult(interaction), meta: { interactionId: interaction.id, background: backgroundSupported }, sentPrompt: prompt };
}

/** True when a native edit failed because the source interaction is gone (expired or not stored). */
export function isMissingParent(err) {
  return err?.status === 404 || (err?.status === 400 && /previous_interaction|not found|expired|does not exist/i.test(err.message));
}
