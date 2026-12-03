// Minimal router: all /api/* requests go through one Vercel Function (Hobby plan limits the
// number of functions per deployment), dispatching by method + path pattern.
import { HttpError, json, readJson } from './http.js';
import { isAuthenticated } from './auth.js';
import { ProviderError } from './providers/errors.js';

const routes = [];

/**
 * Registers a route. Pattern like '/exercises/:id'.
 * opts.public — no auth required; opts.anyContentType — skip JSON content-type check.
 */
export function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp(
    '^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => (keys.push(k), '/([^/]+)')) + '$',
  );
  routes.push({ method, re, keys, handler, opts });
}

export async function dispatch(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  let matched = null;
  let pathMatched = false;
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (r.method === method) {
      matched = { r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
      break;
    }
  }

  try {
    if (!matched) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Метод не поддерживается' : 'Не найдено');
    const { r, params } = matched;
    if (!r.opts.public && !isAuthenticated(request)) throw new HttpError(401, 'Требуется вход');
    // CSRF guard: cross-site forms can't send application/json without a CORS preflight.
    if (!['GET', 'HEAD'].includes(method) && !r.opts.anyContentType) {
      const ct = request.headers.get('content-type') || '';
      if (!ct.includes('application/json')) throw new HttpError(415, 'Ожидается application/json');
    }
    const ctx = { request, url, params, query: url.searchParams, body: () => readJson(request) };
    const result = await r.handler(ctx);
    return result instanceof Response ? result : json(result ?? { ok: true });
  } catch (err) {
    if (err instanceof ProviderError) {
      console.warn(`[api] ${method} ${path} provider error:`, err.message);
      return json({ error: err.message, retryable: err.retryable }, 502);
    }
    if (err instanceof HttpError) {
      return json({ error: err.message, details: err.details }, err.status);
    }
    console.error(`[api] ${method} ${path}`, err);
    return json({ error: `Внутренняя ошибка сервера: ${err.message || err}` }, 500);
  }
}
