import { readQuotaOnce } from './doctor.js';
import { latestReading, LimitMonitor } from './limits.js';
import { ProfileMismatch } from './profile.js';
import { AppServer } from './rpc.js';

// Pool IDs can include account or provider data. Use the same anonymous
// names for the hook and the preview that people ask their agent to run.
export function windowLabels(windows) {
  const id = w => w.key?.slice(0, w.key.lastIndexOf('/'));
  const pools = new Set(windows.map(id));
  const names = new Map();
  if (pools.size > 1) {
    if (pools.delete('codex')) names.set('codex', 'Main pool');
    let i = 0;
    for (const pool of [...pools].sort()) names.set(pool, pools.size === 1 ? 'Other pool' : 'Pool ' + ++i);
  }
  return w => {
    const pool = names.get(id(w)) || '';
    if (w.windowDurationMins) return pool;
    const kind = w.key?.split('/').at(-1);
    const label = kind === 'individual' ? 'Individual allowance' : kind === 'primary' ? 'Primary'
      : kind === 'secondary' ? 'Secondary' : '';
    return [pool, label].filter(Boolean).join(' · ');
  };
}

export function assess(status) {
  if (status.blocked || status.health === 'blocked') return { level: 'pause' };
  const windows = status.windows.toSorted((a, b) => a.remaining - b.remaining);
  const critical = windows.find(w => w.severity === 'handoff');
  if (critical) return { level: 'pause', window: critical };
  const warning = windows.find(w => w.severity === 'warning');
  if (warning) return { level: 'warning', window: warning };
  if (windows.length && status.health === 'fresh') return { level: 'ok', window: windows[0] };
  return { level: 'unknown' };
}

const compatible = (a, b) => a.resetsAt == null || b.resetsAt == null || a.resetsAt === b.resetsAt;

// A missing or malformed reading normally makes a hook warn and continue.
// Keep independent pause evidence for this check only. The merged monitor
// still decides which periods overlap and when a full read confirms recovery.
class ProfileMonitor extends LimitMonitor {
  denied = new Map();

  ingest(data, now, full, updates) {
    if (updates && !this.initial) {
      // The reply can correct initialization. Never stamp an earlier peak
      // or reset time onto a notification received during the actual read.
      this.initial = this.buckets;
      this.buckets = new Map();
    }
    const result = super.ingest(data, now, full, updates);
    if (full && result.health !== 'unknown' && !this.denied.size && !this.initial.size && !updates.size) return result;

    // Only the reply itself can confirm recovery from an earlier denial.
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
    if (!full) return result;
    const final = this.withEvidence(result, now, measured);
    // Overlapping events can prove a reason to save or hold, but a reply
    // with no usable reading cannot confirm that the profile is healthy.
    if (!measured.size && final.windows.length && final.health !== 'unknown') {
      final.health = 'unknown';
      final.canStart = false;
      final.issues.push('Quota response contained no usable readings.');
    }
    return final;
  }

  // A sparse event or reply can omit the duration that selects the weekday policy.
  // Fill that field only for a compatible period. An explicit reply wins.
  inheritDurations(updates, now) {
    let changed = false;
    for (const [id, pool] of updates) {
      for (const [name, window] of Object.entries(pool.windows ?? {})) {
        const current = latestReading(window);
        if (current.windowDurationMins != null) continue;
        const old = latestReading(this.initial.get(id)?.windows?.[name]);
        if (old?.windowDurationMins == null || !Number.isFinite(old.usedPercent)) continue;
        if (!compatible(old, current) || (old.resetsAt != null && old.resetsAt * 1000 <= now)) continue;
        current.windowDurationMins = old.windowDurationMins;
        changed = true;
      }
    }
    return changed;
  }

  // A malformed update marks a window invalid but keeps any earlier valid
  // measurement. Re-evaluate that peak with the final duration, reset and
  // weekday. The original health and permission to start stay unchanged.
  observations(buckets, now) {
    const samples = new LimitMonitor(this.config);
    for (const [id, pool] of buckets) {
      const windows = {};
      for (const [name, reading] of Object.entries(pool.windows ?? {})) {
        const w = latestReading(reading);
        if (Number.isFinite(w.usedPercent)) windows[name] = { ...w, invalid: false };
      }
      samples.buckets.set(id, { windows });
    }
    return samples.evaluate(now).windows;
  }

  withEvidence(result, now, measured) {
    // Resolve the period first. An undated notification may belong to a
    // different window from the one reported during initialization.
    if (this.initial?.size && (this.weekday || this.config.windowThresholds) && this.inheritDurations(this.buckets, now)) result = this.evaluate(now);
    if (this.denied.size) {
      result.blocked = true;
      if (result.health === 'fresh') result.health = 'blocked';
      result.canStart = false;
    }
    const confirmed = new Set(result.windows.map(w => w.key));
    const current = result.health === 'unknown' ? this.observations(this.buckets, now) : result.windows;
    for (const w of current) {
      if (confirmed.has(w.key)) continue;
      if (w.severity === 'handoff' || (w.severity === 'warning' && measured?.has(w.key))) result.windows.push(w);
    }
    if (!this.initial?.size) return result;

    // A reply can correct initialization. A partial read can leave an
    // earlier pause unresolved or omit an independent warning entirely.
    const byKey = new Map(current.map(w => [w.key, w]));
    for (const w of this.observations(this.initial, now)) {
      if (!w.severity || !this.expected[w.key] || (measured?.has(w.key) && confirmed.has(w.key))) continue;
      const latest = byKey.get(w.key);
      if (w.severity === 'warning') {
        const split = w.key.lastIndexOf('/');
        const pool = this.buckets.get(w.key.slice(0, split));
        if (!pool?.invalid && !pool?.windows[w.key.slice(split + 1)]) result.windows.push(w);
        continue;
      }
      if (latest?.resetsAt != null && w.resetsAt != null && latest.resetsAt > w.resetsAt) continue;
      if ((latest?.profiled || (latest && this.config.windowThresholds && [300, 10080].includes(latest.windowDurationMins))) && w.windowDurationMins == null && latest.remaining <= w.remaining && compatible(latest, w)) continue;
      const index = result.windows.findIndex(current => current.key === w.key);
      if (index < 0) result.windows.push(w);
      else if (latest?.severity !== 'handoff' || latest.remaining > w.remaining) result.windows[index] = w;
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
