// App shell: auth gate + hash router.
import { api } from './api.js';
import { $, $$, toast } from './ui.js';

const routes = [
  { re: /^#\/exercises$/, view: 'exercises', nav: 'exercises' },
  { re: /^#\/exercise\/(\d+)$/, view: 'exercise', nav: 'exercises', params: ['id'] },
  { re: /^#\/import$/, view: 'import', nav: 'import' },
];

let cleanup = null;
let authed = false;

async function showLogin() {
  authed = false;
  $('#topbar').classList.add('hidden');
  const { render } = await import('./views/login.js');
  cleanup?.();
  cleanup = null;
  render($('#view'), { onSuccess: () => { authed = true; navigate(); } });
}

async function navigate() {
  if (!authed) return showLogin();
  const hash = location.hash || '#/exercises';
  const r = routes.find((x) => x.re.test(hash));
  if (!r) { location.hash = '#/exercises'; return; }
  const m = r.re.exec(hash);
  const params = Object.fromEntries((r.params || []).map((k, i) => [k, m[i + 1]]));

  $('#topbar').classList.remove('hidden');
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r.nav));

  cleanup?.();
  cleanup = null;
  const root = $('#view');
  root.innerHTML = '<div class="empty"><span class="spinner"></span></div>';
  try {
    const mod = await import(`./views/${r.view}.js`);
    cleanup = (await mod.render(root, params)) || null;
  } catch (e) {
    if (e.status === 401) return;
    console.error(e);
    root.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'card err-text';
    div.textContent = `Ошибка: ${e.message}`;
    root.append(div);
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', navigate);
window.addEventListener('auth:required', () => { if (authed) { toast('Сессия истекла — войдите снова', 'err'); showLogin(); } });

$('#logout').addEventListener('click', async () => {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

(async () => {
  try {
    authed = (await api('/auth/me')).authenticated;
  } catch {
    authed = false;
  }
  navigate();
})();
