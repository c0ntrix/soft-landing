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
    if (updates && !this.initial) {
      // The reply can correct initialization. Never stamp an earlier peak
      // or reset time onto a notification received during the actual read.
      this.initial = this.buckets;
      this.buckets = new Map();
    }
    let result = super.ingest(data, now, full, updates);
    if (updates && this.weekday && this.inheritDurations(this.buckets)) result = this.evaluate(now);
    if (full && result.health !== 'unknown' && !this.denied.size && !this.critical.size) return result;

    // Validate each message on its own. An invalid overlap can hide a valid
    // window in either direction, including one in the reply itself.
    const sample = new LimitMonitor(this.config);
    const { windows } = sample.ingest(data, now, true);
    const measured = new Set(windows.map(w => w.key));
    for (const [id, pool] of sample.buckets) {
      if (!this.config.limitIds.includes('*') && !this.config.limitIds.includes(id)) continue;
      const prior = this.denied.get(id);
      if (pool.spendControlReached || pool.rateLimitReachedType) {
        // A later spending update cannot clear a separate rate limit.
        const rateLimited = pool.rateLimitReachedType || prior === 'rate';
        this.denied.set(id, updates ? 'overlap' : rateLimited ? 'rate' : 'spend');
      } else if (full && prior && prior !== 'overlap') {
        // Only a read requested after the denial can confirm recovery.
        const names = Object.keys(pool.windows);
        const clean = names.length && names.every(name => measured.has(`${id}/${name}`));
        if (clean || (prior === 'spend' && pool.spendControlReached === false)) this.denied.delete(id);
      }
    }
    // When the merge succeeded, use the policy for its resolved duration.
    // A sparse sample alone could incorrectly apply the default threshold.
    const resolved = new Set(result.windows.map(w => w.key));
    for (const w of [...windows.filter(w => !resolved.has(w.key)), ...result.windows]) {
      const prior = this.critical.get(w.key);
      if (prior?.resetsAt != null && w.resetsAt != null && w.resetsAt !== prior.resetsAt) {
        if (w.resetsAt < prior.resetsAt) continue;
        this.critical.delete(w.key);
      } else if (prior && w.remaining >= prior.remaining) continue;
      if (w.severity === 'handoff') this.critical.set(w.key, w);
    }
    return full ? this.withEvidence(result, now, measured) : result;
  }

  // A sparse event or reply can omit the duration that selects the weekday policy.
  // Fill that field only for a compatible period. An explicit reply wins.
  inheritDurations(updates) {
    let changed = false;
    for (const [id, pool] of updates) {
      for (const [name, current] of Object.entries(pool.windows ?? {})) {
        const old = this.initial.get(id)?.windows?.[name];
        if (old?.windowDurationMins == null || old.invalid || current.invalid || current.windowDurationMins != null) continue;
        if (current.resetsAt != null && old.resetsAt != null && current.resetsAt !== old.resetsAt) continue;
        current.windowDurationMins = old.windowDurationMins;
        changed = true;
      }
    }
    return changed;
  }

  withEvidence(result, now, measured) {
    if (this.denied.size) {
      result.blocked = true;
      if (result.health === 'fresh') result.health = 'blocked';
      result.canStart = false;
    }
    // Only a completed read can resolve a conflicting initial observation.
    for (const w of this.critical.values()) {
      const index = result.windows.findIndex(current => current.key === w.key);
      if ((measured?.has(w.key) && index >= 0) || !this.expected[w.key]) continue;
      if (w.resetsAt != null && w.resetsAt * 1000 <= now) continue;
      if (now < w.at || now - w.at > this.config.staleSeconds * 1000) continue;
      if (index < 0) result.windows.push(w);
      else if (result.windows[index].severity !== 'handoff' || result.windows[index].remaining > w.remaining) result.windows[index] = w;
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
