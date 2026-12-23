// Database access. Production: Neon serverless driver over HTTP.
// Local development/testing: set DB_DRIVER=pg to use a plain Postgres (needs devDependency `pg`).
import { HttpError } from './http.js';
import { findDatabaseUrl } from './db-url.js';

let implPromise;

function databaseUrl() {
  const url = findDatabaseUrl();
  if (!url) throw new HttpError(500, 'Не задана переменная окружения DATABASE_URL');
  return url;
}

async function createImpl() {
  const url = databaseUrl();
  if (process.env.DB_DRIVER === 'pg') {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    return {
      query: async (text, params) => (await pool.query(text, params)).rows,
      transaction: async (list) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = [];
          for (const [text, params] of list) out.push((await client.query(text, params)).rows);
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
    };
  }
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url);
  return {
    query: (text, params = []) => sql.query(text, params),
    transaction: (list) => sql.transaction(list.map(([text, params = []]) => sql.query(text, params))),
  };
}

function impl() {
  implPromise ??= createImpl().catch((e) => {
    implPromise = undefined;
    throw e;
  });
  return implPromise;
}

/** Runs a parameterized query, returns rows. */
export async function query(text, params = []) {
  return (await impl()).query(text, params);
}

/** Returns the first row or null. */
export async function one(text, params = []) {
  const rows = await query(text, params);
  return rows[0] ?? null;
}

/** Runs [[text, params], ...] in one non-interactive transaction; returns array of row arrays. */
export async function transaction(list) {
  if (!list.length) return [];
  return (await impl()).transaction(list);
}

export function isUniqueViolation(err) {
  return err?.code === '23505';
}
