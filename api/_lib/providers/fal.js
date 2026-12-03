// fal.ai queue adapter (REST: queue.fal.run). Docs: fal.ai/docs/documentation/model-apis/inference/queue
// Same flow as @fal-ai/client's fal.queue.submit/status/result/cancel, without the dependency.
// Status/result/cancel URLs come from the submit response (they use only owner/app, not the full endpoint path).
import { ProviderError, networkError, providerHttpError } from './errors.js';

const PROVIDER = 'fal';
const QUEUE = () => (process.env.FAL_QUEUE_URL || 'https://queue.fal.run').replace(/\/$/, '');

async function falFetch(url, { method = 'GET', body, timeoutMs = 60_000 } = {}) {
  if (!process.env.FAL_KEY) throw new ProviderError(`${PROVIDER}: не задан FAL_KEY`, { provider: PROVIDER });
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: `Key ${process.env.FAL_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw networkError(PROVIDER, e);
  }
  return res;
}

async function json(res) {
  if (!res.ok) throw await providerHttpError(PROVIDER, res);
  return res.json();
}

export async function submit({ modelConfig, mode, prompt, keyframeUrl, params }) {
  const endpoint = modelConfig.fal?.[mode];
  if (!endpoint) throw new ProviderError(`${PROVIDER}: модель ${modelConfig.label} не поддерживает режим ${mode}`, { provider: PROVIDER });
  const input = { prompt, duration: params.duration, resolution: params.resolution };
  if (mode === 'i2v') {
    if (!keyframeUrl) throw new ProviderError('Нет ключевого кадра для image-to-video');
    input.start_image_url = keyframeUrl;
  } else {
    input.aspect_ratio = params.aspectRatio;
  }
  const r = await json(await falFetch(`${QUEUE()}/${endpoint}`, { method: 'POST', body: input }));
  if (!r.request_id) throw new ProviderError(`${PROVIDER}: в ответе нет request_id`, { provider: PROVIDER });
  return {
    taskId: r.request_id,
    done: false,
    meta: { endpoint, statusUrl: r.status_url, responseUrl: r.response_url, cancelUrl: r.cancel_url },
    sentPrompt: prompt,
  };
}

/** Request URLs: from the submit response, or rebuilt from owner/app of the endpoint. */
function urls(taskId, meta = {}) {
  const app = (meta.endpoint || '').split('/').slice(0, 2).join('/');
  const base = `${QUEUE()}/${app}/requests/${encodeURIComponent(taskId)}`;
  return { status: meta.statusUrl || `${base}/status`, response: meta.responseUrl || base, cancel: meta.cancelUrl || `${base}/cancel` };
}

export async function status(taskId, job) {
  const u = urls(taskId, job?.provider_meta);
  const st = await json(await falFetch(u.status));
  if (st.status === 'IN_QUEUE') return { state: 'processing', progress: st.queue_position != null ? { queuePosition: st.queue_position } : null };
  if (st.status === 'IN_PROGRESS') return { state: 'processing' };
  if (st.status !== 'COMPLETED') return { state: 'processing' };
  if (st.error) return { state: 'failed', error: `${PROVIDER}: ${st.error}${st.error_type ? ` (${st.error_type})` : ''}` };
  const res = await falFetch(st.response_url || u.response, { timeoutMs: 60_000 });
  if (!res.ok) {
    const e = await providerHttpError(PROVIDER, res);
    if (e.retryable) throw e;
    return { state: 'failed', error: e.message };
  }
  const out = await res.json();
  const v = out.video;
  if (!v?.url) return { state: 'failed', error: `${PROVIDER}: в ответе нет видео` };
  return { state: 'done', video: { mimeType: v.content_type || 'video/mp4', url: v.url } };
}

export async function cancel(taskId, job) {
  await falFetch(urls(taskId, job?.provider_meta).cancel, { method: 'PUT', timeoutMs: 15_000 });
}
