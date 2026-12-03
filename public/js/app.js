// App shell: auth gate + hash router.
import { api } from './api.js';
import { $, $$, toast } from './ui.js';
import { queue } from './queue.js';
import { resumeKeyframes } from './lib/keyframe-runner.js';
import { resumeJobs } from './lib/job-runner.js';

const routes = [
  { re: /^#\/exercises$/, view: 'exercises', nav: 'exercises' },
  { re: /^#\/exercise\/(\d+)$/, view: 'exercise', nav: 'exercises', params: ['id'] },
  { re: /^#\/import$/, view: 'import', nav: 'import' },
  { re: /^#\/presets$/, view: 'presets', nav: 'presets' },
  { re: /^#\/presets\/(\d+)$/, view: 'presets', nav: 'presets', params: ['id'] },
  { re: /^#\/keyframes$/, view: 'keyframes', nav: 'keyframes' },
  { re: /^#\/generate$/, view: 'generate', nav: 'generate' },
  { re: /^#\/queue$/, view: 'queue', nav: 'queue' },
  { re: /^#\/review$/, view: 'review', nav: 'review' },
  { re: /^#\/compare$/, view: 'compare', nav: 'compare' },
  { re: /^#\/compare\/(\d+)$/, view: 'compare', nav: 'compare', params: ['id'] },
  { re: /^#\/stats$/, view: 'stats', nav: 'stats' },
];

let resumed = false;
function onAuthenticated() {
  if (resumed) return;
  resumed = true;
  resumeKeyframes();
  resumeJobs();
}

// Queue indicator in the top bar
queue.addEventListener('change', () => {
  const c = queue.counts();
  const pill = $('#queue-pill');
  pill.classList.toggle('hidden', c.active === 0 && !queue.paused);
  pill.innerHTML = queue.paused
    ? '⏸ пауза'
    : `<span class="spinner"></span> ${c.running} в работе${c.queued + c.waiting ? ` · ${c.queued + c.waiting} ждут` : ''}`;
});
queue.addEventListener('budget', (e) => toast(`${e.detail}\nОчередь поставлена на паузу.`, 'err', 10000));
queue.addEventListener('idle', () => {
  const c = queue.counts();
  if (c.done + c.failed > 0) toast(`Очередь пуста: готово ${c.done}${c.failed ? `, ошибок ${c.failed}` : ''}`, c.failed ? 'err' : 'ok');
});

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
  onAuthenticated();
  const hash = location.hash || '#/exercises';
  const r = routes.find((x) => x.re.test(hash));
  if (!r) { location.hash = '#/exercises'; return; }
  const m = r.re.exec(hash);
  const params = Object.fromEntries((r.params || []).map((k, i) => [k, m[i + 1]]));

  $('#topbar').classList.remove('hidden');
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r.nav));
  $('#nav a.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });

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
