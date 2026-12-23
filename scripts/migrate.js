// Applies db/migrations/*.sql in order, once each (tracked in schema_migrations).
// Usage: npm run migrate   (reads DATABASE_URL from env / .env.local)
// Also the Vercel build command: there it runs for production only, so previews never touch the schema.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDatabaseUrl } from '../api/_lib/db-url.js';

if (process.env.VERCEL && process.env.VERCEL_ENV !== 'production') {
  console.log('Не production-сборка: миграции пропущены');
  process.exit(0);
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const url = findDatabaseUrl();
if (!url) {
  console.error('DATABASE_URL не задан. Выполните `vercel env pull .env.local` или задайте переменную.');
  process.exit(1);
}

const { Pool } = process.env.DB_DRIVER === 'pg'
  ? (await import('pg')).default
  : await import('@neondatabase/serverless');

const pool = new Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  let applied = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    process.stdout.write(`→ ${file} ... `);
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log('ok');
      applied++;
    } catch (e) {
      await client.query('ROLLBACK');
      console.log('ОШИБКА');
      throw e;
    }
  }
  console.log(applied ? `Применено миграций: ${applied}` : 'База актуальна, новых миграций нет');
} finally {
  client.release();
  await pool.end();
}
