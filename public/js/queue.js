// Browser-side task queue: per-provider concurrency, retries with exponential backoff
// (retryable errors / 429), pause, cancel, dependencies. A single instance lives for the whole SPA.
// Task state is also persisted server-side, so after a reload the runners re-enqueue unfinished work.

const DEFAULT_LIMIT = 3;
const MAX_ATTEMPTS = 3;

function isRetryable(err) {
  if (err?.data?.details?.code === 'budget') return false;
  if (err?.status === 0) return true; // network
  if (err?.data?.retryable) return true;
  return err?.status === 429 || err?.status === 503 || err?.status === 504;
}

class TaskQueue extends EventTarget {
  constructor() {
    super();
    this.tasks = new Map();
    this.limits = JSON.parse(localStorage.getItem('evs.limits') || '{}');
    this.paused = false;
    this.timer = null;
  }

  limit(provider) { return this.limits[provider] ?? DEFAULT_LIMIT; }

  setLimit(provider, n) {
    this.limits[provider] = Math.max(1, Math.min(10, Number(n) || DEFAULT_LIMIT));
    localStorage.setItem('evs.limits', JSON.stringify(this.limits));
    this.pump();
  }

  /**
   * @param {{key: string, provider: string, label: string, run: () => Promise<any>, after?: string, group?: string}} t
   */
  add(t) {
    const existing = this.tasks.get(t.key);
    if (existing && ['queued', 'running', 'waiting'].includes(existing.state)) return existing;
    const task = { attempts: 0, maxAttempts: MAX_ATTEMPTS, ...t, state: 'queued', error: null, nextAt: 0, addedAt: Date.now() };
    this.tasks.set(t.key, task);
    this.emit();
    queueMicrotask(() => this.pump());
    return task;
  }

  get(key) { return this.tasks.get(key); }

  list(filter = () => true) { return [...this.tasks.values()].filter(filter); }

  counts(group) {
    const c = { queued: 0, running: 0, waiting: 0, done: 0, failed: 0, canceled: 0 };
    for (const t of this.tasks.values()) if (!group || t.group === group) c[t.state]++;
    c.active = c.queued + c.running + c.waiting;
    return c;
  }

  pause() { this.paused = true; this.emit(); }
  resume() { this.paused = false; this.emit(); this.pump(); }

  cancel(key) {
    const t = this.tasks.get(key);
    if (!t || ['done', 'failed', 'canceled'].includes(t.state)) return;
    // A running request can't be aborted server-side; its result is simply ignored.
    t.state = 'canceled';
    this.emit();
    this.pump();
  }

  cancelAll(group) {
    for (const t of this.tasks.values()) if ((!group || t.group === group)) this.cancel(t.key);
  }

  clearFinished() {
    for (const [k, t] of this.tasks) if (['done', 'failed', 'canceled'].includes(t.state)) this.tasks.delete(k);
    this.emit();
  }

  emit(detail) { this.dispatchEvent(new CustomEvent('change', { detail })); }

  depReady(t) {
    if (!t.after) return true;
    const dep = this.tasks.get(t.after);
    return !dep || ['done', 'failed', 'canceled'].includes(dep.state);
  }

  pump() {
    clearTimeout(this.timer);
    if (this.paused) return;
    const now = Date.now();
    let nextWake = Infinity;
    const running = {};
    for (const t of this.tasks.values()) if (t.state === 'running') running[t.provider] = (running[t.provider] || 0) + 1;
    for (const t of this.tasks.values()) {
      if (t.state !== 'queued' && t.state !== 'waiting') continue;
      if (t.nextAt > now) { nextWake = Math.min(nextWake, t.nextAt); continue; }
      if (!this.depReady(t)) continue;
      if ((running[t.provider] || 0) >= this.limit(t.provider)) continue;
      running[t.provider] = (running[t.provider] || 0) + 1;
      this.execute(t);
    }
    if (nextWake < Infinity) this.timer = setTimeout(() => this.pump(), nextWake - now + 50);
  }

  async execute(t) {
    t.state = 'running';
    t.attempts++;
    t.startedAt = Date.now();
    this.emit();
    try {
      const result = await t.run(t);
      if (t.state === 'canceled') return;
      t.state = 'done';
      t.result = result;
      t.error = null;
    } catch (err) {
      if (t.state === 'canceled') return;
      t.error = err.message || String(err);
      if (err?.data?.details?.code === 'budget') {
        t.state = 'failed';
        this.pause();
        this.dispatchEvent(new CustomEvent('budget', { detail: t.error }));
      } else if (isRetryable(err) && t.attempts < t.maxAttempts) {
        t.state = 'waiting';
        t.nextAt = Date.now() + 2000 * 2 ** t.attempts + Math.random() * 1000; // 4s, 8s, …
      } else {
        t.state = 'failed';
      }
    } finally {
      t.finishedAt = Date.now();
      this.emit({ key: t.key });
      this.pump();
      if (this.counts().active === 0) this.dispatchEvent(new CustomEvent('idle'));
    }
  }
}

export const queue = new TaskQueue();
