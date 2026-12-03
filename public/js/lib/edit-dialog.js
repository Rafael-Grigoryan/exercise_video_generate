// "Поправить" dialog: instruction + strategy (native edit / new generation) + params for a new generation.
import { api, getConfig } from '../api.js';
import { $, debounce, html, toast } from '../ui.js';
import { mountParamsPanel } from './params-panel.js';
import { playerHtml, bindPlayers } from './player.js';
import { enqueueJobs, publishJob } from './job-runner.js';

const ANGLE = { front: 'спереди', side: 'сбоку' };
const EXAMPLES = ['колени не должны заходить за носки', 'темп медленнее', 'спина прямая всё движение', 'камера неподвижна'];

/** Opens the dialog for a finished job. Resolves with the new edit job, or null if closed. */
export async function openEditDialog(parent) {
  const config = await getConfig();
  const model = config.videoModels.find((m) => m.id === parent.model_id);
  const baseMode = parent.mode === 'edit' ? parent.provider_meta?.edit?.baseMode : parent.mode;
  const dlg = document.createElement('dialog');
  dlg.className = 'wide';
  document.body.append(dlg);
  const history = parent.provider_meta?.edit?.history || [];

  dlg.innerHTML = String(html`
    <div class="row" style="margin-bottom:10px">
      <strong>Поправить: ${parent.exercise_name} · ${ANGLE[parent.angle]} · ${model?.label || parent.model_id}</strong>
      <span class="spacer"></span><button data-close>✕</button>
    </div>
    <div class="lightbox">
      <div>${playerHtml(parent, { models: config.videoModels })}</div>
      <div class="stack">
        ${history.length ? html`<div class="small muted">Уже поправлено: ${history.map((h, i) => html`<div>${i + 1}. ${h}</div>`)}</div>` : ''}
        <label class="field"><span>Что поправить</span>
          <textarea id="ed-text" rows="3" placeholder="например: колени не должны заходить за носки, темп медленнее (Ctrl+Enter — отправить)"></textarea></label>
        <div class="chips-wrap">${EXAMPLES.map((e) => html`<button type="button" class="chip btn-ghost btn-sm" data-ex="${e}">+ ${e}</button>`)}</div>
        <div id="ed-strategy" class="stack small"></div>
        <div id="ed-params"></div>
        <div id="ed-estimate" class="estimate small muted">…</div>
        <div class="row"><span class="spacer"></span><button data-close>Отмена</button><button class="btn-primary" id="ed-go" disabled>Поправить</button></div>
      </div>
    </div>`);
  bindPlayers(dlg);

  let strategy = null; // null = server default (native when possible)
  let panel = null;
  let plan = null;
  const body = () => ({
    instruction: $('#ed-text', dlg).value.trim() || '…',
    strategy: strategy || 'auto',
    ...(panel ? { params: panel.get() } : {}),
  });

  function drawStrategy() {
    const box = $('#ed-strategy', dlg);
    const s = plan.strategy;
    box.innerHTML = String(html`
      ${plan.native_available ? html`
        <div><label><input type="radio" name="ed-s" value="native" ${s === 'native' ? 'checked' : ''}>
          <strong>Нативная правка</strong> — модель меняет только то, что попросили (продолжение диалога)</label></div>
        <div><label><input type="radio" name="ed-s" value="regenerate" ${s === 'regenerate' ? 'checked' : ''}>
          <strong>Новая генерация</strong> ${baseMode === 'i2v' ? 'из того же ключевого кадра' : 'по тексту'}: исходный промпт + все правки</label></div>`
      : html`<div class="muted">${plan.native_blocker}.<br>Будет новая генерация ${baseMode === 'i2v' ? 'из того же ключевого кадра' : 'по тексту'}: исходный промпт + все правки как обязательные требования.</div>`}`);
    // params can be changed only for a new generation
    const pbox = $('#ed-params', dlg);
    if (s === 'regenerate' && !panel) {
      panel = mountParamsPanel(pbox, {
        models: [model], showAngles: false, withKeyframe: baseMode === 'i2v', lockAspect: baseMode === 'i2v', persist: false,
        params: { ...parent.params, loop: Boolean(parent.params.lastFrame), angles: [parent.angle] },
        onChange: () => estimate(),
      });
    } else if (s === 'native' && panel) {
      panel = null;
      pbox.innerHTML = '';
    }
    if (s === 'native') pbox.innerHTML = String(html`<div class="small muted">Параметры как у исходного: ${parent.params.resolution} · ${parent.params.aspectRatio} · ${parent.params.duration} с</div>`);
  }

  const estimate = debounce(async () => {
    try {
      plan = await api(`/jobs/${parent.id}/edit`, { method: 'POST', body: { ...body(), dry_run: true } });
      drawStrategy();
      $('#ed-estimate', dlg).innerHTML = String(html`Оценка ≈ <strong>$${plan.est_cost_usd.toFixed(3)}</strong> · ${plan.params.resolution}, ${plan.params.aspectRatio}, ${plan.params.duration} с${plan.adjustments.length ? html`<div class="warn-text">${plan.adjustments.map((a) => a.note).join('; ')}</div>` : ''}`);
      $('#ed-go', dlg).disabled = !$('#ed-text', dlg).value.trim();
    } catch (e) {
      $('#ed-estimate', dlg).innerHTML = String(html`<span class="err-text">${e.message}</span>`);
      $('#ed-go', dlg).disabled = true;
    }
  }, 300);

  return new Promise((resolve) => {
    const close = (result) => { dlg.close(); dlg.remove(); resolve(result); };
    dlg.addEventListener('click', async (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) return close(null);
      const ex = e.target.closest('[data-ex]');
      if (ex) {
        const t = $('#ed-text', dlg);
        t.value = t.value.trim() ? `${t.value.trim().replace(/[,.]$/, '')}, ${ex.dataset.ex}` : ex.dataset.ex;
        return estimate();
      }
      if (e.target.id === 'ed-go') {
        e.target.disabled = true;
        try {
          const r = await api(`/jobs/${parent.id}/edit`, { method: 'POST', body: body() });
          publishJob(r.job);
          await enqueueJobs([r.job]);
          toast(r.strategy === 'native' ? 'Правка отправлена (нативная)' : 'Правка отправлена: новая генерация', 'ok');
          close(r.job);
        } catch (err) {
          toast(err.message, 'err');
          e.target.disabled = false;
        }
      }
    });
    dlg.addEventListener('change', (e) => {
      if (e.target.name === 'ed-s') { strategy = e.target.value; estimate(); }
    });
    dlg.addEventListener('input', (e) => { if (e.target.id === 'ed-text') estimate(); });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !$('#ed-go', dlg).disabled) $('#ed-go', dlg).click();
    });
    dlg.addEventListener('cancel', () => close(null));
    dlg.showModal();
    $('#ed-text', dlg).focus();
    estimate();
  });
}
