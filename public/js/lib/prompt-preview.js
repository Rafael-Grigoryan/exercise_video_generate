// Final prompt preview (keyframe + video) for an exercise; used in the preset editor and exercise card.
import { api } from '../api.js';
import { $, html } from '../ui.js';

/**
 * Renders into `box`. `getRequest()` returns the /prompt/preview body (exercise_id, preset_id, angle, draft…).
 * Returns { refresh }.
 */
export function mountPromptPreview(box, getRequest) {
  let tab = 'keyframe';
  let last = null;
  let seq = 0;
  box.innerHTML = String(html`
    <div class="tabs">
      <button class="tab active" data-tab="keyframe">Ключевой кадр</button>
      <button class="tab" data-tab="video">Видео</button>
      <span class="spacer"></span>
      <button class="btn-ghost btn-sm" data-copy title="Скопировать">Копировать</button>
    </div>
    <pre class="prompt-text" data-out><span class="muted">…</span></pre>
    <div class="small muted" data-meta></div>`);

  const draw = () => {
    const out = $('[data-out]', box);
    if (!last) return;
    if (last.error) { out.textContent = last.error; out.classList.add('err-text'); return; }
    out.classList.remove('err-text');
    const p = last[tab];
    out.textContent = tab === 'video' ? p.prompt : p.full;
    $('[data-meta]', box).innerHTML = String(tab === 'video' && p.negative
      ? html`<strong>Негативные ограничения</strong> (моделям без отдельного поля добавляются в конец как «Avoid: …»): ${p.negative}`
      : html`Пресет #${last.preset_id}, версия ${last.version}. ${tab === 'keyframe' ? 'Для кадра негативные ограничения уже добавлены в текст.' : ''}`);
  };

  box.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) {
      tab = t.dataset.tab;
      box.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === t));
      draw();
    }
    if (e.target.closest('[data-copy]') && last && !last.error) {
      navigator.clipboard?.writeText(tab === 'video' ? last.video.prompt : last.keyframe.full);
    }
  });

  async function refresh() {
    const req = getRequest();
    if (!req?.exercise_id) {
      last = null;
      $('[data-out]', box).innerHTML = '<span class="muted">Выберите упражнение для превью</span>';
      $('[data-meta]', box).textContent = '';
      return;
    }
    const my = ++seq;
    try {
      const res = await api('/prompt/preview', { method: 'POST', body: req });
      if (my === seq) { last = res; draw(); }
    } catch (e) {
      if (my === seq) { last = { error: e.message }; draw(); }
    }
  }
  return { refresh };
}
