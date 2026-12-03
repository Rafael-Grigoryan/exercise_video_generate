// Gemini API — Interactions API (REST). Docs: aistudio.google.com/docs/interactions-overview
import { HttpError } from '../http.js';
import { ProviderError, networkError, providerHttpError } from './errors.js';

const BASE = process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
const API_REVISION = '2026-05-20';
export const PROVIDER = 'Gemini';

function apiKey() {
  const k = process.env.GEMINI_API_KEY;
  if (!k) throw new HttpError(500, 'Не задана переменная окружения GEMINI_API_KEY');
  return k;
}

export async function geminiFetch(path, { method = 'GET', body, timeoutMs = 240_000 } = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'x-goog-api-key': apiKey(),
        'content-type': 'application/json',
        'Api-Revision': API_REVISION,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw networkError(PROVIDER, e);
  }
  if (!res.ok) throw await providerHttpError(PROVIDER, res);
  return res.json();
}

/** All content blocks of model_output steps. */
export function outputContent(interaction) {
  return (interaction.steps || [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content || []);
}

export function interactionError(interaction) {
  const errs = (interaction.errors || []).map((e) => e.message).filter(Boolean).join('; ');
  const text = outputContent(interaction).filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
  return errs || text || `статус ${interaction.status}`;
}

/** Downloads an image URL (our Blob) into an inline Interactions image block. */
export async function inlineImage(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new ProviderError(`Не удалось скачать референс ${url}: ${e.message}`, { retryable: true });
  }
  if (!res.ok) throw new ProviderError(`Не удалось скачать референс (${res.status}): ${url}`, { retryable: res.status >= 500 });
  const buf = Buffer.from(await res.arrayBuffer());
  let mime = (res.headers.get('content-type') || '').split(';')[0];
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) {
    mime = /\.png($|\?)/i.test(url) ? 'image/png' : /\.webp($|\?)/i.test(url) ? 'image/webp' : 'image/jpeg';
  }
  return { block: { type: 'image', mime_type: mime, data: buf.toString('base64') }, bytes: buf.length };
}
