// Model statistics: average generation time and cost, % approved, average rating, % errors — with filters.
import { api, getConfig } from '../api.js';
import { $, html, store, toast } from '../ui.js';

const PERIODS = [['1', '24 часа'], ['7', '7 дней'], ['30', '30 дней'], ['90', '90 дней'], ['', 'Всё время'], ['custom', 'Свой период']];
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const secs = (ms) => (ms == null ? '—' : ms >= 90_000 ? `${(ms / 60_000).toFixed(1)} мин` : `${Math.round(ms / 1000)} с`);
const usd = (v, d = 3) => (v == null ? '—' : `$${Number(v).toFixed(d)}`);

/** Index of the best row per metric (only when at least two models have a value). */
export function bestRows(rows) {
  const pick = (key, better) => {
    const c = rows.map((r, i) => [r[key], i]).filter(([v]) => v != null);
    if (c.length < 2) return -1;
    return c.reduce((a, b) => (better(b[0], a[0]) ? b : a))[1];
  };
  const lower = (a, b) => a < b;
  const higher = (a, b) => a > b;
  return {
    error_rate: pick('error_rate', lower),
    avg_gen_time_ms: pick('avg_gen_time_ms', lower),
    avg_cost_usd: pick('avg_cost_usd', lower),
    approved_rate: pick('approved_rate', higher),
    avg_rating: pick('avg_rating', higher),
  };
}

export async function render(root) {
  const [config, { presets }] = await Promise.all([getConfig(), api('/presets')]);
  const label = (id) => config.videoModels.find((m) => m.id === id)?.label || id;
  const f = { period: '30', from: '', to: '', preset_id: '', mode: '', duration: '', resolution: '', aspect: '', audio: '', ...store.get('stats.filter', {}) };
  let facets = null;

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Статистика моделей</h1><div class="muted small">Стоимость — оценка по прайсу из models.config.js (та же, что для дневного лимита).</div></div>
      <div class="actions"><a class="btn" href="#/compare">Сравнение</a></div>
    </div>
    <div class="toolbar" id="filters">
      <select data-f="period">${PERIODS.map(([v, t]) => html`<option value="${v}" ${f.period === v ? 'selected' : ''}>${t}</option>`)}</select>
      <span id="custom" class="row ${f.period === 'custom' ? '' : 'hidden'}" style="gap:6px">
        <input type="date" data-f="from" value="${f.from}"> — <input type="date" data-f="to" value="${f.to}">
      </span>
      <select data-f="preset_id"><option value="">Все пресеты</option>${presets.map((p) => html`<option value="${p.id}" ${String(f.preset_id) === String(p.id) ? 'selected' : ''}>${p.name}${p.archived ? ' (архив)' : ''}</option>`)}</select>
      <select data-f="mode">
        <option value="">Все режимы</option>
        ${[['i2v', 'из кадра'], ['t2v', 'из текста'], ['edit', 'правки']].map(([v, t]) => html`<option value="${v}" ${f.mode === v ? 'selected' : ''}>${t}</option>`)}
      </select>
      <span id="facet-filters" class="row" style="gap:10px"></span>
    </div>
    <div class="card" style="padding:0 8px;overflow-x:auto" id="table"><div class="empty"><span class="spinner"></span></div></div>
    <div class="muted small" style="margin-top:8px">
      Ошибки — доля упавших среди завершённых (готово + ошибка). Одобрено — доля одобренных среди готовых видео
      (одобрить можно одно видео на упражнение и ракурс, поэтому при сравнении многих моделей доля у каждой ниже).
      Время — от отправки провайдеру до готового видео.
    </div>`);

  const drawFacets = () => {
    const sel = (key, title, values, fmt = (v) => v) => html`<select data-f="${key}"><option value="">${title}</option>${values.map((v) => html`<option value="${v}" ${String(f[key]) === String(v) ? 'selected' : ''}>${fmt(v)}</option>`)}</select>`;
    $('#facet-filters', root).innerHTML = String(html`
      ${sel('duration', 'Любая длительность', facets.durations, (v) => `${v} с`)}
      ${sel('resolution', 'Любое разрешение', facets.resolutions)}
      ${sel('aspect', 'Любой формат', facets.aspects)}
      <select data-f="audio"><option value="">Звук: любой</option><option value="1" ${f.audio === '1' ? 'selected' : ''}>Со звуком</option><option value="0" ${f.audio === '0' ? 'selected' : ''}>Без звука</option></select>`);
  };

  const query = () => {
    const qs = new URLSearchParams();
    if (f.period === 'custom') {
      if (f.from) qs.set('from', new Date(`${f.from}T00:00:00`).toISOString());
      if (f.to) qs.set('to', new Date(new Date(`${f.to}T00:00:00`).getTime() + 86_400_000).toISOString());
    } else if (f.period) qs.set('from', new Date(Date.now() - Number(f.period) * 86_400_000).toISOString());
    for (const k of ['preset_id', 'mode', 'duration', 'resolution', 'aspect', 'audio']) if (f[k]) qs.set(k, f[k]);
    return qs;
  };

  const load = async () => {
    const data = await api(`/stats?${query()}`);
    if (!facets) { facets = data.facets; drawFacets(); }
    const rows = data.models;
    if (!rows.length) { $('#table', root).innerHTML = '<div class="empty">Нет задач за этот период и с такими фильтрами.</div>'; return; }
    const best = bestRows(rows);
    const cell = (i, key, text) => html`<td class="num ${best[key] === i ? 'best' : ''}">${text}</td>`;
    const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
    const tDone = sum('done');
    const tFailed = sum('failed');
    const rated = sum('rated');
    $('#table', root).innerHTML = String(html`
      <table class="table stats-table">
        <thead><tr>
          <th>Модель</th><th class="num">Готово / всего</th><th class="num">Ошибки</th><th class="num">Ср. время</th>
          <th class="num">Ср. цена</th><th class="num">Потрачено</th><th class="num">Одобрено</th><th class="num">Ср. оценка</th>
        </tr></thead>
        <tbody>${rows.map((r, i) => html`<tr>
          <td><strong>${label(r.model_id)}</strong>${r.active ? html` <span class="badge badge-info">${r.active} в работе</span>` : ''}</td>
          <td class="num">${r.done} / ${r.total}${r.canceled ? html`<div class="muted small">отменено ${r.canceled}</div>` : ''}</td>
          ${cell(i, 'error_rate', html`${pct(r.error_rate)}<div class="muted small">${r.failed} шт.</div>`)}
          ${cell(i, 'avg_gen_time_ms', secs(r.avg_gen_time_ms))}
          ${cell(i, 'avg_cost_usd', usd(r.avg_cost_usd))}
          <td class="num">${usd(r.spent_usd, 2)}</td>
          ${cell(i, 'approved_rate', html`${pct(r.approved_rate)}<div class="muted small">${r.approved} шт. · отклонено ${r.rejected}</div>`)}
          ${cell(i, 'avg_rating', html`${r.avg_rating == null ? '—' : `★ ${r.avg_rating.toFixed(1)}`}<div class="muted small">оценок: ${r.rated}</div>`)}
        </tr>`)}</tbody>
        <tfoot><tr>
          <td>Всего</td><td class="num">${tDone} / ${sum('total')}</td>
          <td class="num">${pct(tDone + tFailed ? tFailed / (tDone + tFailed) : null)}</td><td></td><td></td>
          <td class="num">${usd(sum('spent_usd'), 2)}</td>
          <td class="num">${sum('approved')}</td>
          <td class="num">${rated ? `★ ${(rows.reduce((s, r) => s + (r.avg_rating || 0) * r.rated, 0) / rated).toFixed(1)}` : '—'}</td>
        </tr></tfoot>
      </table>`);
  };

  $('#filters', root).addEventListener('change', (e) => {
    const k = e.target.dataset.f;
    if (!k) return;
    f[k] = e.target.value;
    $('#custom', root).classList.toggle('hidden', f.period !== 'custom');
    store.set('stats.filter', f);
    load().catch((err) => toast(err.message, 'err'));
  });

  await load();
  return null;
}
