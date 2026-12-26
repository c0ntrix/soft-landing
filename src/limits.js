import { weekdayFormatter } from './config.js';

const windowNames = ['primary', 'secondary', 'individual'];

// A full read normally starts clean. Its only prior observations are events
// received during that request. Never refresh their age with an older reply.
function mergeWindow(previous, incoming, now, full) {
  if (full && previous?.invalid) return previous;
  const comparable = Number.isFinite(previous?.resetsAt) && Number.isFinite(incoming.resetsAt);
  if (comparable && incoming.resetsAt < previous.resetsAt) return previous;
  const used = incoming.usedPercent;
  const reset = incoming.resetsAt;
  const badReset = reset != null && (!Number.isFinite(reset) || Number.isNaN(new Date(reset * 1000).getTime()));
  if (badReset || !Number.isFinite(used) || used < 0 || used > 100) {
    // Keep the last valid usage and period. A later sparse reading in the
    // same period must not look like a fresh allowance after bad data.
    return { ...previous, invalid: true, at: now };
  }
  const newPeriod = comparable && incoming.resetsAt > previous.resetsAt;
  if (!Number.isFinite(previous?.usedPercent) || newPeriod) return { ...incoming, remaining: 100 - used, at: now };

  // Out-of-order observations cannot replenish a window without a confirmed reset.
  const usedPercent = Math.max(previous.usedPercent, used);
  const [latest, other] = full ? [previous, incoming] : [incoming, previous];
  return {
    ...latest, usedPercent, remaining: 100 - usedPercent, at: full ? previous.at : now,
    resetsAt: latest.resetsAt ?? other.resetsAt,
    windowDurationMins: latest.windowDurationMins ?? other.windowDurationMins,
  };
}

// Pure quota policy. No model calls, clocks, network or filesystem access.
export class LimitMonitor {
  constructor(config, saved = {}) {
    this.config = config;
    this.buckets = new Map();
    this.sent = saved.sent || {};
    this.expected = saved.expected || {};
    this.ordinaryUsageBlocked = saved.ordinaryUsageBlocked === true;
    this.health = null;
    this.weekday = config.weekdayThresholds && weekdayFormatter(config.weekdayThresholds.timeZone);
  }
  evaluateDayChange(now) {
    if (this.weekday && this.weekday.format(now).toLowerCase() !== this.lastWeekday) return this.evaluate(now);
    return null;
  }
  ingest(payload, now, full = false, updates) {
    // Only a full read can confirm recovery after an explicit account denial.
    // Older servers may never supply this field.
    if (full && typeof payload?.ordinaryUsageAllowed === 'boolean') {
      this.ordinaryUsageBlocked = !payload.ordinaryUsageAllowed;
    }
    const map = payload?.rateLimitsByLimitId;
    const incoming = map && Object.keys(map).length ? map : payload?.rateLimits ? { [payload.rateLimits.limitId || 'codex']: payload.rateLimits } : {};
    // A sparse event supersedes only the fields it supplied. Seed the full
    // read with those observations, retaining their original freshness times.
    if (full) this.buckets = new Map(updates);
    for (const [id, value] of Object.entries(incoming)) {
      if (!value || typeof value !== 'object') continue;
      const bucket = this.buckets.get(id) || { windows: {} };
      const changed = !full && updates ? updates.get(id) || { windows: {} } : null;
      for (const key of windowNames) {
        const individual = value.individualLimit;
        const w = key === 'individual' ? (individual ? { usedPercent: typeof individual.remainingPercent === 'number' ? 100 - individual.remainingPercent : NaN, resetsAt: individual.resetsAt, windowDurationMins: null } : null) : value[key];
        if (!w) continue;
        const previous = bucket.windows[key];
        const reading = mergeWindow(previous, w, now, full);
        if (reading === previous) continue;
        this.expected[`${id}/${key}`] = true;
        bucket.windows[key] = reading;
        if (changed) changed.windows[key] = reading;
      }
      for (const key of ['spendControlReached', 'rateLimitReachedType']) {
        if (!full && value[key] == null) continue;
        if (full && bucket[key]) continue; // Preserve an overlapping account block.
        bucket[key] = value[key] ?? null;
        if (changed) changed[key] = bucket[key];
      }
      if (changed) updates.set(id, changed);
      this.buckets.set(id, bucket);
    }
    return this.evaluate(now);
  }
  evaluate(now) {
    const windows = [], issues = [], actions = [];
    const weekday = this.weekday?.format(now).toLowerCase();
    this.lastWeekday = weekday;
    const profile = this.config.weekdayThresholds;
    const dayThresholds = profile?.days[weekday];
    const fiveHourThresholds = dayThresholds || this.config;
    let blocked = this.ordinaryUsageBlocked;
    const ids = this.config.limitIds.includes('*') ? [...new Set([...this.buckets.keys(), ...Object.keys(this.expected).map(key => key.slice(0, key.lastIndexOf('/')))])] : this.config.limitIds;
    if (!ids.length) issues.push('No limit buckets available');
    for (const id of ids) {
      const bucket = this.buckets.get(id);
      if (!bucket || !Object.keys(bucket.windows).length) { issues.push(`${id}: limit data unavailable`); continue; }
      if (bucket.spendControlReached || bucket.rateLimitReachedType) blocked = true;
      for (const name of windowNames) {
        const key = `${id}/${name}`;
        const w = bucket.windows[name];
        if (!w) {
          if (this.expected[key]) issues.push(`${key}: invalid (missing window)`);
          continue;
        }
        const expired = Number.isFinite(w.resetsAt) && w.resetsAt * 1000 <= now;
        const stale = now < w.at || now - w.at > this.config.staleSeconds * 1000;
        if (w.invalid || stale || expired) { issues.push(`${key}: ${w.invalid ? 'invalid' : expired ? 'reset needs fresh confirmation' : 'stale'}`); continue; }
        const profiled = Boolean(this.weekday) && w.windowDurationMins === 300;
        const { warningRemaining, handoffRemaining } = profiled ? fiveHourThresholds : this.config;
        const pauseAt = this.config.mode === 'pause' ? warningRemaining : handoffRemaining;
        const severity = w.remaining <= pauseAt ? 'handoff' : w.remaining <= warningRemaining ? 'warning' : null;
        windows.push({ key, ...w, severity, profiled });
        const old = this.sent[key];
        const newPeriod = old && Number.isFinite(w.resetsAt) && Number.isFinite(old.reset) && w.resetsAt > old.reset;
        if (newPeriod || w.remaining > warningRemaining + 2 || (this.config.mode === 'pause' && !severity)) delete this.sent[key];
        else if (profiled && old?.severity === 'handoff' && old.handoffRemaining !== undefined &&
                 old.handoffRemaining !== handoffRemaining && severity !== 'handoff') {
          // A threshold change can rearm escalation within the same quota window.
          old.severity = 'warning';
        }
        const sent = this.sent[key];
        if (severity && (!sent || (severity === 'handoff' && sent.severity === 'warning'))) {
          actions.push({ key, severity, remaining: w.remaining, resetsAt: w.resetsAt ?? null });
          this.sent[key] = { severity, reset: w.resetsAt ?? null };
          if (profiled) this.sent[key].handoffRemaining = handoffRemaining;
        }
      }
    }
    const health = issues.length ? 'unknown' : blocked ? 'blocked' : 'fresh';
    if (health !== this.health && health !== 'fresh') {
      const reason = this.ordinaryUsageBlocked ? 'Ordinary usage blocked pending account confirmation'
        : blocked ? 'Account reports a reached limit' : issues.join('; ');
      actions.push({ key: 'data', severity: 'handoff', reason });
    }
    this.health = health;
    const result = { health, windows, issues, actions, canStart: health === 'fresh' && windows.length > 0 && windows.every(w => w.severity !== 'handoff') };
    if (profile) {
      const { warningRemaining, handoffRemaining } = fiveHourThresholds;
      result.fiveHourPolicy = { weekday, timeZone: profile.timeZone, fallback: !dayThresholds, warningRemaining, handoffRemaining };
      if (this.config.mode === 'pause') result.fiveHourPolicy.pauseAtWarning = true;
    }
    return result;
  }
  discardQueuedWarning({ key, resetsAt }) {
    // A withdrawn notice was never steered, even if recovery was inside the hysteresis band.
    if (this.sent[key]?.reset === resetsAt) delete this.sent[key];
  }
  rearmHandoffs(windows) {
    // A safe preflight still keeps warning suppression for the same window.
    for (const { key } of windows) {
      if (this.sent[key]?.severity === 'handoff') this.sent[key].severity = 'warning';
    }
  }
  saved() { return { sent: this.sent, expected: this.expected, ordinaryUsageBlocked: this.ordinaryUsageBlocked }; }
}

export function formatFiveHourPolicy(policy) {
  if (!policy) return null;
  const { weekday, timeZone, fallback, warningRemaining, handoffRemaining } = policy;
  if (typeof weekday !== 'string' || typeof timeZone !== 'string' || typeof fallback !== 'boolean' ||
      !Number.isFinite(warningRemaining) || !Number.isFinite(handoffRemaining)) return null;
  const source = fallback ? 'top-level fallback' : 'weekday profile';
  const policyLabel = policy.pauseAtWarning ? `pause at ${warningRemaining}%`
    : `warn at ${warningRemaining}% | handoff at ${handoffRemaining}%`;
  return `5h thresholds (${weekday}, ${timeZone}, ${source}) | ${policyLabel}`;
}
