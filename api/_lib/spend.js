// Daily spend guard: estimated costs over a rolling 24h window (jobs + keyframes).
import { HttpError } from './http.js';
import { one } from './db.js';

export function dailyLimitUsd() {
  const v = Number(process.env.MAX_DAILY_SPEND_USD);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export async function spentLast24h() {
  const row = await one(`
    SELECT
      COALESCE((SELECT sum(est_cost_usd) FROM jobs
                 WHERE created_at > now() - interval '24 hours' AND status NOT IN ('queued', 'canceled')), 0)
    + COALESCE((SELECT sum(est_cost_usd) FROM keyframes
                 WHERE COALESCE(started_at, created_at) > now() - interval '24 hours'
                   AND status NOT IN ('pending')), 0) AS spent`);
  return Number(row.spent);
}

/** Throws 429 if starting work costing `addUsd` would exceed MAX_DAILY_SPEND_USD. */
export async function assertBudget(addUsd) {
  const limit = dailyLimitUsd();
  if (limit == null) return;
  const spent = await spentLast24h();
  if (spent + addUsd > limit) {
    throw new HttpError(429,
      `Дневной лимит расходов $${limit.toFixed(2)} исчерпан: за 24 ч потрачено ≈ $${spent.toFixed(2)}, ` +
      `задача стоит ≈ $${addUsd.toFixed(2)}. Увеличьте MAX_DAILY_SPEND_USD или подождите.`,
      { code: 'budget' });
  }
}
