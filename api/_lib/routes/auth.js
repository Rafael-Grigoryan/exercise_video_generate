import { route } from '../router.js';
import { HttpError, json } from '../http.js';
import { checkPassword, clearCookie, isAuthenticated, sessionCookie } from '../auth.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

route('POST', '/auth/login', async ({ request, body }) => {
  const { password } = await body();
  if (typeof password !== 'string' || !checkPassword(password)) {
    await sleep(800); // slows down brute force
    throw new HttpError(401, 'Неверный пароль');
  }
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(request) });
}, { public: true });

route('POST', '/auth/logout', ({ request }) => json({ ok: true }, 200, { 'set-cookie': clearCookie(request) }), { public: true });

route('GET', '/auth/me', ({ request }) => ({ authenticated: isAuthenticated(request) }), { public: true });
