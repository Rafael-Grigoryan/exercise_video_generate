// Finds the Postgres connection string. Vercel lets you pick a prefix when connecting a Neon store
// (e.g. STORAGE_DATABASE_URL), so the prefixed names are accepted too.
const NAMES = ['DATABASE_URL', 'POSTGRES_URL', 'STORAGE_DATABASE_URL', 'STORAGE_POSTGRES_URL'];

export function findDatabaseUrl(env = process.env) {
  for (const name of NAMES) if (env[name]) return env[name];
  return null;
}
