// Vercel AI Gateway video adapter (AI SDK experimental_startVideo / experimental_getVideoStatus).
// Docs: vercel.com/docs/ai-gateway/modalities/video-generation (+ image-to-video, text-to-video pages)
// - Async job: start returns an `operation` (JSON) we keep in provider_meta; each status call is one check.
// - Images go in as hosted URLs (Blob) — the start request is capped at 300 KiB, so no inline base64.
// - i2v: frameImages first_frame (+ last_frame); output follows the frame's aspect ratio.
// - There is no documented cancel for gateway jobs: a canceled job is only dropped on our side.
import { ProviderError } from './errors.js';

const PROVIDER = 'AI Gateway';
let sdk = null;

/** Loads the AI SDK lazily (it is large; other routes should not pay for it on cold start). */
async function load() {
  if (!process.env.AI_GATEWAY_API_KEY) throw new ProviderError(`${PROVIDER}: не задан AI_GATEWAY_API_KEY`, { provider: PROVIDER });
  if (!sdk) {
    const [{ createGateway }, ai] = await Promise.all([import('@ai-sdk/gateway'), import('ai')]);
    sdk = {
      gateway: createGateway({
        apiKey: process.env.AI_GATEWAY_API_KEY,
        ...(process.env.AI_GATEWAY_BASE_URL ? { baseURL: process.env.AI_GATEWAY_BASE_URL } : {}),
      }),
      startVideo: ai.experimental_startVideo,
      getVideoStatus: ai.experimental_getVideoStatus,
    };
  }
  return sdk;
}

/** Maps AI SDK / gateway errors to ProviderError with a readable message. */
function toProviderError(e) {
  if (e instanceof ProviderError) return e;
  const status = e.statusCode ?? e.status ?? e.cause?.statusCode ?? null;
  const detail = String(e.message || e).slice(0, 500);
  let msg;
  if (status === 401 || status === 403) msg = `${PROVIDER}: ключ API неверный или нет доступа`;
  else if (status === 402) msg = `${PROVIDER}: недостаточно кредитов (для видео нужен баланс от $10)`;
  else if (status === 429) msg = `${PROVIDER}: превышен лимит запросов (429)`;
  else if (status === 413) msg = `${PROVIDER}: запрос слишком большой`;
  else if (status >= 400 && status < 500) msg = `${PROVIDER}: запрос отклонён`;
  else if (status >= 500) msg = `${PROVIDER}: ошибка на стороне провайдера (${status})`;
  else msg = `${PROVIDER}: сетевая ошибка`;
  return new ProviderError(`${msg} — ${detail}`, {
    provider: PROVIDER, status, retryable: status == null || status === 408 || status === 429 || status >= 500,
  });
}

const warningText = (w) => w.message || [w.feature, w.details].filter(Boolean).join(': ') || w.type;

/**
 * @returns {{ taskId, done: false, meta: { operation, jobId, warnings }, sentPrompt }}
 */
export async function submit({ modelConfig, mode, prompt, keyframeUrl, lastFrameUrl, refImages = [], params }) {
  const g = modelConfig.gateway || {};
  const caps = modelConfig.capabilities;
  const providerOptions = { ...g.providerOptions };
  if (g.resolutionOption?.[params.resolution]) providerOptions.resolution = g.resolutionOption[params.resolution];

  const { gateway, startVideo } = await load();
  const call = { model: gateway.videoModel(modelConfig.id), duration: params.duration, maxRetries: 1 };
  if (g.providerKey) call.providerOptions = { [g.providerKey]: providerOptions };
  let text = prompt;
  if (mode === 'i2v') {
    if (!keyframeUrl) throw new ProviderError('Нет ключевого кадра для image-to-video');
    call.frameImages = [{ image: keyframeUrl, frameType: 'first_frame' }];
    if (lastFrameUrl) call.frameImages.push({ image: lastFrameUrl, frameType: 'last_frame' });
    if (!caps.aspectFromKeyframe) call.aspectRatio = params.aspectRatio;
  } else {
    call.aspectRatio = params.aspectRatio;
    const refs = refImages.slice(0, caps.maxRefImages || 0);
    if (refs.length) {
      call.inputReferences = refs;
      text = `${refs.map((_, i) => `Image ${i + 1}`).join(', ')}: reference images of the trainer and the studio to use. ${prompt}`;
    }
  }
  call.prompt = text;

  let r;
  try {
    r = await startVideo(call);
  } catch (e) {
    throw toProviderError(e);
  }
  const job = r.providerMetadata?.gateway?.asyncJob;
  const jobId = (job && typeof job === 'object' && job.jobId) || null;
  return {
    taskId: jobId || `op_${Date.now()}`,
    done: false,
    meta: { operation: r.operation, jobId, warnings: (r.warnings || []).map(warningText) },
    sentPrompt: text,
  };
}

/** One status check. */
export async function status(taskId, job) {
  const operation = job?.provider_meta?.operation;
  if (!operation) return { state: 'failed', error: `${PROVIDER}: у задачи нет operation — отправьте заново` };
  const { gateway, getVideoStatus } = await load();
  const model = gateway.videoModel(job.model_id);
  let st;
  try {
    st = await getVideoStatus(model, { operation, maxRetries: 1 });
  } catch (e) {
    throw toProviderError(e);
  }
  if (st.status === 'pending') return { state: 'processing' };
  if (st.status === 'error') return { state: 'failed', error: `${PROVIDER}: ${st.error}` };
  const v = st.videos?.[0];
  if (!v) return { state: 'failed', error: `${PROVIDER}: в ответе нет видео` };
  const mimeType = v.mediaType || 'video/mp4';
  if (v.type === 'url') return { state: 'done', video: { mimeType, url: v.url } };
  if (v.type === 'base64') return { state: 'done', video: { mimeType, base64: v.data } };
  if (v.data instanceof Uint8Array) return { state: 'done', video: { mimeType, base64: Buffer.from(v.data).toString('base64') } };
  return { state: 'failed', error: `${PROVIDER}: неизвестный формат видео (${v.type})` };
}

// No cancel API is documented for gateway video jobs.
export async function cancel() {}
