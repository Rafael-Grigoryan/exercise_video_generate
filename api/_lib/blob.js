// Vercel Blob helpers. Browsers upload images directly to Blob (client upload), so files
// never pass through the 4.5 MB function body limit.
import { handleUpload } from '@vercel/blob/client';
import { del, put } from '@vercel/blob';
import { HttpError } from './http.js';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const ALLOWED_PREFIXES = ['uploads/', 'presets/', 'keyframes/'];
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function token() {
  const t = process.env.BLOB_READ_WRITE_TOKEN;
  if (!t) throw new HttpError(500, 'Не задана переменная окружения BLOB_READ_WRITE_TOKEN (создайте Blob store в Vercel)');
  return t;
}

/** Handles the token exchange for `upload()` from @vercel/blob/client. Auth is checked by the router. */
export async function handleClientUpload(request, body) {
  return handleUpload({
    token: token(),
    request,
    body,
    onBeforeGenerateToken: async (pathname) => {
      if (!ALLOWED_PREFIXES.some((p) => pathname.startsWith(p)) || pathname.includes('..')) {
        throw new Error('Недопустимый путь загрузки');
      }
      return {
        allowedContentTypes: IMAGE_TYPES,
        maximumSizeInBytes: MAX_IMAGE_BYTES,
        addRandomSuffix: true,
      };
    },
  });
}

/** Server-side upload (keyframes, videos fetched from providers). */
export async function putFile(pathname, data, contentType) {
  return put(pathname, data, { access: 'public', contentType, addRandomSuffix: true, token: token() });
}

/** Deletes blobs; failures are logged, not thrown (DB row removal must not depend on it). */
export async function deleteFiles(urls) {
  const list = urls.filter(Boolean);
  if (!list.length || !process.env.BLOB_READ_WRITE_TOKEN) return;
  try {
    await del(list, { token: token() });
  } catch (e) {
    console.warn('[blob] delete failed', e.message);
  }
}
