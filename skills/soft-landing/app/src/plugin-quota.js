import { readQuotaOnce } from './doctor.js';
import { LimitMonitor } from './limits.js';
import { ProfileMismatch } from './profile.js';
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

const compatible = (a, b) => a.resetsAt == null || b.resetsAt == null || a.resetsAt === b.resetsAt;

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
    if (updates && this.weekday && this.inheritDurations(this.buckets, now)) result = this.evaluate(now);
    if (full && result.health !== 'unknown' && !this.denied.size && !this.critical.size) return result;

    // Validate each message on its own. An invalid overlap can hide a valid
    // window in either direction, including one in the reply itself.
    const sample = new LimitMonitor(this.config);
    let { windows } = sample.ingest(data, now, true);
    // A malformed overlap can leave the merged window unusable. Its last
    // valid duration still tells us which policy applies to this sample.
    if (this.weekday && this.inheritDurations(sample.buckets, now, this.buckets)) {
      windows = sample.evaluate(now).windows;
    }
    const measured = new Set(windows.map(w => w.key));
    for (const [id, pool] of sample.buckets) {
      if (!this.config.limitIds.includes('*') && !this.config.limitIds.includes(id)) continue;
      const prior = this.denied.get(id);
      if (pool.spendControlReached || pool.rateLimitReachedType) {
        // A later spending update cannot clear a separate rate limit.
        const rateLimited = pool.rateLimitReachedType || prior === 'rate';
        this.denied.set(id, updates ? 'overlap' : rateLimited ? 'rate' : 'spend');
      } else if (full && prior && prior !== 'overlap') {
        // The reply itself must cover every window reported in this check.
        // Even a malformed window counts here, without making it a permanent
        // expectation. A full uncapped reply can retire an earlier allowance.
        const current = this.buckets.get(id);
        const seen = { ...this.initial.get(id)?.windows, ...current.windows };
        if (pool.uncapped && !current.invalid && !current.windows.individual) delete seen.individual;
        const names = Object.keys(seen);
        const clean = names.length && names.every(name => measured.has(`${id}/${name}`));
        if (clean || (prior === 'spend' && pool.spendControlReached === false)) this.denied.delete(id);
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
    return full ? this.withEvidence(result, now, measured) : result;
  }

  // A sparse event or reply can omit the duration that selects the weekday policy.
  // Fill that field only for a compatible period. An explicit reply wins.
  inheritDurations(updates, now, merged) {
    let changed = false;
    for (const [id, pool] of updates) {
      for (const [name, current] of Object.entries(pool.windows ?? {})) {
        if (current.invalid || current.windowDurationMins != null) continue;
        let old = merged?.get(id)?.windows?.[name];
        if (old?.windowDurationMins == null) {
          old = this.initial?.get(id)?.windows?.[name];
          if (old?.windowDurationMins == null || old.invalid) continue;
        }
        if (!compatible(old, current) || (old.resetsAt != null && old.resetsAt * 1000 <= now)) continue;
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
    // A different pool or window may be all we get before a disconnect.
    // Re-evaluate the earlier warnings at the current time. Even an invalid
    // replacement takes precedence over an old warning for the same window.
    if (this.initial?.size && result.health === 'unknown') {
      const prior = new LimitMonitor(this.config);
      prior.buckets = this.initial;
      for (const w of prior.evaluate(now).windows) {
        if (w.severity !== 'warning' || !this.expected[w.key]) continue;
        const split = w.key.lastIndexOf('/');
        const pool = this.buckets.get(w.key.slice(0, split));
        if (!pool?.invalid && !pool?.windows[w.key.slice(split + 1)]) result.windows.push(w);
      }
    }
    // Only a completed read can resolve a conflicting initial observation.
    for (const w of this.critical.values()) {
      const index = result.windows.findIndex(current => current.key === w.key);
      if ((measured?.has(w.key) && index >= 0) || !this.expected[w.key]) continue;
      // A sparse sample alone could apply a stricter default threshold.
      // Keep the resolved weekday policy when it covers at least that use.
      const current = result.windows[index];
      if (current?.profiled && w.windowDurationMins == null && current.remaining <= w.remaining && compatible(current, w)) continue;
      if (w.resetsAt != null && w.resetsAt * 1000 <= now) continue;
      if (now < w.at || now - w.at > this.config.staleSeconds * 1000) continue;
      if (index < 0) result.windows.push(w);
      else if (current.severity !== 'handoff' || current.remaining > w.remaining) result.windows[index] = w;
      result.canStart = false;
    }
    return result;
  }
}

export async function checkProfile(config, rpc = new AppServer({
  serverArgs: ['--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps'], timeoutMs: 4500,
})) {
  // Bound the whole check, including initialization, below the hook timeout.
  const timeout = setTimeout(() => rpc.fail(new Error('Quota check timed out')), 5000);
  const monitor = new ProfileMonitor(config);
  try {
    return await readQuotaOnce(rpc, monitor, { excludeResetCreditDetails: true });
  } catch (error) {
    // A different profile cannot speak for the one that requested this check.
    if (error instanceof ProfileMismatch) throw error;
    const now = Date.now();
    const observed = monitor.withEvidence(monitor.evaluate(now), now);
    // A fresh notification can still justify asking for a save or a pause.
    // A failed read can never establish that the account is clear to start.
    const { level } = assess(observed);
    if (level !== 'warning' && level !== 'pause') throw error;
    return {
      ...observed, health: 'unknown', canStart: false,
      issues: [...observed.issues, 'Quota read failed. Using limits reported during this check.'],
    };
  } finally { clearTimeout(timeout); await rpc.close(); }
}
