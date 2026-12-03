import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one, query } from '../db.js';
import { deleteFiles, handleClientUpload } from '../blob.js';

// Token exchange for direct browser → Blob uploads.
route('POST', '/blob/upload', async ({ request, body }) => {
  const payload = await body();
  try {
    return await handleClientUpload(request, payload);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, `Загрузка отклонена: ${e.message}`);
  }
});

const isBlobUrl = (u) => {
  try {
    const { protocol, hostname } = new URL(u);
    return protocol === 'https:' && hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
};

async function checkExercise(id) {
  if (id == null) return null;
  const ex = await one('SELECT id FROM exercises WHERE id = $1', [toInt(id, 'exercise_id')]);
  if (!ex) throw new HttpError(404, 'Упражнение не найдено');
  return ex.id;
}

route('GET', '/images', async ({ query: q }) => {
  if (q.get('unassigned') === '1') {
    return { images: await query('SELECT * FROM exercise_images WHERE exercise_id IS NULL ORDER BY created_at DESC') };
  }
  const exerciseId = toInt(q.get('exercise_id'), 'exercise_id');
  return { images: await query('SELECT * FROM exercise_images WHERE exercise_id = $1 ORDER BY sort, id', [exerciseId]) };
});

// Registers an image that the browser has already uploaded to Blob.
route('POST', '/images', async ({ body }) => {
  const { url, pathname, filename, content_type, size_bytes, exercise_id } = await body();
  if (!isBlobUrl(url)) throw new HttpError(400, 'Ожидается URL файла в Vercel Blob');
  const exId = await checkExercise(exercise_id);
  const image = await one(
    `INSERT INTO exercise_images (exercise_id, url, pathname, filename, content_type, size_bytes, sort)
     VALUES ($1, $2, $3, $4, $5, $6,
             COALESCE((SELECT max(sort) + 1 FROM exercise_images WHERE exercise_id = $1), 0))
     RETURNING *`,
    [exId, url, String(pathname || ''), String(filename || 'image'), content_type || null,
      Number.isFinite(size_bytes) ? size_bytes : null],
  );
  return { image };
});

// Assign / unassign an image.
route('PATCH', '/images/:id', async ({ params, body }) => {
  const id = toInt(params.id);
  const { exercise_id } = await body();
  const exId = await checkExercise(exercise_id);
  const image = await one(
    `UPDATE exercise_images SET exercise_id = $1,
            sort = COALESCE((SELECT max(sort) + 1 FROM exercise_images WHERE exercise_id = $1), 0)
      WHERE id = $2 RETURNING *`,
    [exId, id],
  );
  if (!image) throw new HttpError(404, 'Картинка не найдена');
  return { image };
});

route('DELETE', '/images/:id', async ({ params }) => {
  const image = await one('DELETE FROM exercise_images WHERE id = $1 RETURNING url', [toInt(params.id)]);
  if (!image) throw new HttpError(404, 'Картинка не найдена');
  await deleteFiles([image.url]);
  return { ok: true };
});
