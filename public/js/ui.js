// Tiny UI toolkit: safe HTML templating, toasts, confirm dialog, formatting.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
/** Marks a string as trusted HTML (no escaping). */
export const raw = (s) => new Raw(String(s));

function fmt(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(fmt).join('');
  if (v == null || v === false) return '';
  return esc(v);
}

/** Tagged template: interpolations are HTML-escaped unless wrapped by raw()/html``. */
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? fmt(vals[i]) : ''); });
  return new Raw(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, type = 'info', ms = 4000) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'err' ? ms * 2 : ms);
}

export function confirmDialog(text, { okText = 'OK', danger = false } = {}) {
  const dlg = $('#confirm');
  $('#confirm-text').textContent = text;
  const ok = $('#confirm-ok');
  ok.textContent = okText;
  ok.className = danger ? 'btn-danger' : 'btn-primary';
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); ok.onclick = null; $('#confirm-cancel').onclick = null; resolve(v); };
    ok.onclick = () => done(true);
    $('#confirm-cancel').onclick = () => done(false);
    dlg.oncancel = () => done(false);
    dlg.showModal();
  });
}

export const humanizeMuscle = (m) => String(m).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function fmtDate(s) {
  if (!s) return '';
  return new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

/** Per-session persisted state (filters, selection). */
export const store = {
  get(key, fallback) {
    try { return JSON.parse(sessionStorage.getItem(`evs.${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) { sessionStorage.setItem(`evs.${key}`, JSON.stringify(value)); },
};
