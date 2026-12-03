// Normalizes provider failures into readable messages + a retryable flag.

export class ProviderError extends Error {
  constructor(message, { retryable = false, status = null, provider = '' } = {}) {
    super(message);
    this.retryable = retryable;
    this.status = status;
    this.provider = provider;
  }
}

/** Builds a ProviderError from an HTTP response of a provider API. */
export async function providerHttpError(provider, res) {
  let detail = '';
  try {
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.detail?.[0]?.msg || j.detail || j.message || text;
    } catch {
      detail = text;
    }
  } catch { /* ignore */ }
  detail = String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 500);
  const s = res.status;
  let msg;
  if (s === 401 || s === 403) msg = `${provider}: ключ API неверный или без доступа к модели`;
  else if (s === 429) msg = `${provider}: превышен лимит запросов или квота (429)`;
  else if (s === 400 || s === 422) msg = `${provider}: запрос отклонён`;
  else if (s === 404) msg = `${provider}: модель или задача не найдена`;
  else if (s >= 500) msg = `${provider}: ошибка на стороне провайдера (${s})`;
  else msg = `${provider}: ошибка ${s}`;
  const err = new ProviderError(detail ? `${msg} — ${detail}` : msg, {
    provider, status: s, retryable: s === 429 || s === 408 || s >= 500,
  });
  return err;
}

/** Wraps network failures/timeouts. */
export function networkError(provider, err) {
  const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
  return new ProviderError(
    timeout ? `${provider}: превышено время ожидания ответа` : `${provider}: сетевая ошибка (${err?.message || err})`,
    { provider, retryable: true },
  );
}
