// HTTP helpers shared by all routes.

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function json(data, status = 200, headers = {}) {
  const h = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x));
    else h.set(k, v);
  }
  return new Response(JSON.stringify(data), { status, headers: h });
}

/** Reads a JSON body with a size cap (Vercel limit is 4.5 MB anyway). */
export async function readJson(request, maxBytes = 4_000_000) {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Слишком большое тело запроса');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Тело запроса — некорректный JSON');
  }
}

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new HttpError(500, `Не задана переменная окружения ${name}`);
  return value;
}

export function toInt(value, name = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Некорректный ${name}`);
  return n;
}
