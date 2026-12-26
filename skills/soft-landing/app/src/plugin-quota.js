import { readQuotaOnce } from './doctor.js';
import { LimitMonitor } from './limits.js';
import { AppServer } from './rpc.js';

export function assess(status) {
  if (status.blocked || status.health === 'blocked') return { level: 'pause' };
  const windows = status.windows.toSorted((a, b) => a.remaining - b.remaining);
  const critical = windows.find(w => w.severity === 'handoff');
  if (critical) return { level: 'pause', window: critical };
  const warning = windows.find(w => w.severity === 'warning');
  if (warning) return { level: 'warning', window: warning };
  return { level: windows.length && status.health === 'fresh' ? 'ok' : 'unknown' };
}

// A missing or malformed reading normally makes a hook warn and continue.
// Keep independent pause evidence for this check only. The merged monitor
// still decides which periods overlap and when a full read confirms recovery.
class ProfileMonitor extends LimitMonitor {
  critical = new Map();
  denied = new Map();

  ingest(data, now, full, updates) {
    const result = super.ingest(data, now, full, updates);
    if (full && result.health !== 'unknown' && !this.denied.size) return result;

    // Validate each message on its own. An invalid overlap can hide a valid
    // window in either direction, including one in the reply itself.
    const sample = new LimitMonitor(this.config);
    const { windows } = sample.ingest(data, now, true);
    const measured = new Set(windows.map(w => w.key));
    for (const [id, pool] of sample.buckets) {
      if (!this.config.limitIds.includes('*') && !this.config.limitIds.includes(id)) continue;
      if (pool.spendControlReached || pool.rateLimitReachedType) {
        this.denied.set(id, updates ? 'during' : 'before');
      } else if (full && this.denied.get(id) === 'before') {
        // Only a read requested after the denial can confirm recovery.
        const names = Object.keys(pool.windows);
        const clean = names.length && names.every(name => measured.has(`${id}/${name}`));
        if (pool.spendControlReached === false || clean) this.denied.delete(id);
      }
    }
    for (const w of [...windows, ...result.windows]) {
      const prior = this.critical.get(w.key);
      if (prior?.resetsAt != null && w.resetsAt != null && w.resetsAt !== prior.resetsAt) {
        if (w.resetsAt < prior.resetsAt) continue;
        this.critical.delete(w.key);
      } else if (prior && w.remaining >= prior.remaining) continue;
      if (w.severity === 'handoff') this.critical.set(w.key, w);
    }
    return full ? this.withEvidence(result, now) : result;
  }

  withEvidence(result, now) {
    if (this.denied.size) {
      result.blocked = true;
      if (result.health === 'fresh') result.health = 'blocked';
      result.canStart = false;
    }
    // A usable merged window wins. A full uncapped read retires a spend cap.
    const confirmed = new Set(result.windows.map(w => w.key));
    for (const w of this.critical.values()) {
      if (confirmed.has(w.key) || !this.expected[w.key]) continue;
      if (w.resetsAt != null && w.resetsAt * 1000 <= now) continue;
      if (now < w.at || now - w.at > this.config.staleSeconds * 1000) continue;
      result.windows.push(w);
      result.canStart = false;
    }
    return result;
  }
}

export async function checkProfile(config, rpc = new AppServer({
  args: ['--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps'], timeoutMs: 4500,
})) {
  // Bound the whole check, including initialization, below the hook timeout.
  const timeout = setTimeout(() => rpc.fail(new Error('Quota check timed out')), 5000);
  const monitor = new ProfileMonitor(config);
  try {
    return await readQuotaOnce(rpc, monitor, { excludeResetCreditDetails: true });
  } catch (error) {
    const now = Date.now();
    const observed = monitor.withEvidence(monitor.evaluate(now), now);
    if (assess(observed).level === 'pause') return observed;
    throw error;
  } finally { clearTimeout(timeout); await rpc.close(); }
}
