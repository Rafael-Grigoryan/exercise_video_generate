// Direct browser → Vercel Blob uploads (bypass the 4.5 MB function limit).
import { upload } from '../../vendor/blob-client.js';
import { api } from '../api.js';

const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_BYTES = 15 * 1024 * 1024;

export async function uploadImage(file, folder) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const contentType = file.type || TYPES[ext];
  if (!Object.values(TYPES).includes(contentType)) {
    throw new Error(`${file.name}: поддерживаются только JPG, PNG и WebP`);
  }
  if (file.size > MAX_BYTES) throw new Error(`${file.name}: файл больше 15 MB`);
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '_');
  try {
    const blob = await upload(`${folder}/${safeName}`, file, {
      access: 'public',
      handleUploadUrl: '/api/blob/upload',
      contentType,
    });
    return { url: blob.url, pathname: blob.pathname, filename: file.name, content_type: contentType, size_bytes: file.size };
  } catch (e) {
    throw new Error(`${file.name}: не удалось загрузить в Blob (${e.message})`);
  }
}

/** Uploads to Blob and registers in the DB; exerciseId null = unassigned. */
export async function uploadExerciseImage(file, { exerciseId = null, slug = null } = {}) {
  const meta = await uploadImage(file, `uploads/${slug || 'unassigned'}`);
  const { image } = await api('/images', { method: 'POST', body: { ...meta, exercise_id: exerciseId } });
  return image;
}

/** Runs async fn over items with limited parallelism. Returns [{ok, value|error}] in order. */
export async function runPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try { results[i] = { ok: true, value: await fn(items[i], i) }; } catch (error) { results[i] = { ok: false, error }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
