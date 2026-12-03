// Single-password auth with a signed HttpOnly cookie.
import crypto from 'node:crypto';
import { HttpError, requireEnv } from './http.js';

const COOKIE = 'evs_session';
const TTL_MS = 30 * 24 * 3600 * 1000;

function secret() {
  const s = requireEnv('SESSION_SECRET');
  if (s.length < 16) throw new HttpError(500, 'SESSION_SECRET слишком короткий (нужно ≥ 16 символов)');
  return s;
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

// The password hash is mixed into the signature, so changing APP_PASSWORD logs out all sessions.
function sign(payload) {
  const pw = sha256(requireEnv('APP_PASSWORD')).toString('hex');
  return crypto.createHmac('sha256', secret()).update(`${payload}|${pw}`).digest('base64url');
}

function safeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function checkPassword(input) {
  const expected = requireEnv('APP_PASSWORD');
  return crypto.timingSafeEqual(sha256(input), sha256(expected));
}

function parseCookies(request) {
  const out = {};
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isSecure(request) {
  const proto = request.headers.get('x-forwarded-proto') || new URL(request.url).protocol.replace(':', '');
  return proto === 'https';
}

export function sessionCookie(request) {
  const exp = Date.now() + TTL_MS;
  const payload = `v1.${exp}`;
  const value = `${payload}.${sign(payload)}`;
  return [
    `${COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(TTL_MS / 1000)}`,
    isSecure(request) ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

export function clearCookie(request) {
  return [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', isSecure(request) ? 'Secure' : '']
    .filter(Boolean).join('; ');
}

export function isAuthenticated(request) {
  const raw = parseCookies(request)[COOKIE];
  if (!raw) return false;
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  return safeEqual(parts[2], sign(`${parts[0]}.${parts[1]}`));
}
