// Fetch wrapper for /api: JSON in/out, readable errors, 401 → login screen.

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const hasBody = method !== 'GET' && method !== 'HEAD';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: hasBody ? { 'content-type': 'application/json' } : {},
      body: hasBody ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    throw new ApiError('Нет связи с сервером', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (res.status === 401 && !path.startsWith('/auth/')) {
    window.dispatchEvent(new CustomEvent('auth:required'));
  }
  if (!res.ok) throw new ApiError(data?.error || `Ошибка сервера (${res.status})`, res.status, data);
  return data;
}

let configPromise = null;
/** /api/config, cached for the session (models, capabilities, limits). */
export function getConfig(refresh = false) {
  if (refresh || !configPromise) configPromise = api('/config').catch((e) => { configPromise = null; throw e; });
  return configPromise;
}
