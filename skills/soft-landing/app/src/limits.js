import { weekdayFormatter, windowDefaults, defaults } from './config.js';

const windowNames = ['primary', 'secondary', 'individual'];
const afterExpiry = Symbol('undated usage after expiry');
const invalidPool = Symbol('unidentified quota pool');
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function windowSeverity(used, warning, handoff, mode) {
  // Compare sums to include decimal boundaries despite subtraction rounding.
  if (used + (mode === 'pause' ? warning : handoff) >= 100) return 'handoff';
  return used + warning >= 100 ? 'warning' : null;
}

export function effectiveThresholds(window, config, fiveHourPolicy) {
  if (window.profiled) return fiveHourPolicy;
  if (window.windowDurationMins === 300) return config.windowThresholds?.fiveHour ?? config;
  if (window.windowDurationMins === 10080) return config.windowThresholds?.weekly ?? config;
  return config;
}

// Policy for one validated reading. Supply only explicit,
// validated pairs, never a defaults-merged config. Session/environment pairs
// replace the file policy upstream. Existing saved pairs count as explicit.
export function resolveWindowPolicy(name, reading, overrides = {}) {
  const minutes = name === 'individual' ? null : reading.windowDurationMins;
  const fiveHour = minutes === 300;
  const weekly = minutes === 10080;
  const custom = fiveHour ? overrides.weekday ?? overrides.fiveHour : weekly ? overrides.weekly : undefined;
  const fallback = fiveHour ? windowDefaults.fiveHour : weekly ? windowDefaults.weekly : defaults;
  const { warningRemaining, handoffRemaining } = custom ?? overrides.global ?? fallback;
  const severity = windowSeverity(reading.usedPercent, warningRemaining, handoffRemaining, overrides.mode);
  return { warningRemaining, handoffRemaining, severity };
}

// A delayed reset can refer to an older period. Use the undated usage
// observed after that reset while waiting to learn the new period.
export const latestReading = window => window?.[afterExpiry] ?? window;

export function validateSavedMonitor(saved = {}) {
  const dictionary = (value, valid) => value === undefined || (record(value) &&
    Object.entries(value).every(([key, entry]) => /^.+\/(primary|secondary|individual)$/.test(key) && valid(entry)));
  if (!record(saved) || !dictionary(saved.expected, entry => entry === true) ||
      !dictionary(saved.sent, entry => record(entry) && ['warning', 'handoff'].includes(entry.severity)
        && (entry.reset == null || Number.isFinite(entry.reset))) ||
      (saved.ordinaryUsageBlocked !== undefined && typeof saved.ordinaryUsageBlocked !== 'boolean')) {
    throw new Error('Invalid saved quota windows. Inspect the run before resuming.');
  }
}

// Codex reports Unix seconds. Date alone also accepts a millisecond value
// misread as a reset tens of thousands of years in the future.
const year10000 = Date.UTC(10000, 0, 1) / 1000;
function validReading({ usedPercent, resetsAt }) {
  return Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100 &&
    (resetsAt == null || (Number.isFinite(resetsAt) && resetsAt >= 0 && resetsAt < year10000));
}

// Broken data cannot establish a reset or change the age of an observation.
function invalidWindow(previous, now, explicitFields) {
  const reading = { ...previous, invalid: true, at: previous?.at ?? now };
  if (explicitFields) explicitFields.set(reading, explicitFields.get(previous));
  return reading;
}

// An event after an observed expiry takes precedence over samples from
// before it. Otherwise keep usage whose only date predates this poll.
function undatedUsage(reading, fields) {
  return reading?.[afterExpiry] ?? fields?.get(reading)?.undated;
}

// A full read normally starts clean. Its only prior observations are events
// received during that request. Never refresh their age with an older reply.
function mergeWindow(previous, incoming, now, full, explicitFields) {
  // The new period clears dated usage from the expired window. Undated
  // events received after expiry may already describe the new period.
  if (Number.isFinite(previous?.resetsAt) && incoming.resetsAt != null && incoming.resetsAt > previous.resetsAt) {
    previous = undatedUsage(previous, explicitFields) ?? previous;
  }
  // Metadata inherited from before the request cannot date a sparse event
  // or override an explicit duration in the reply.
  const previousFields = explicitFields?.get(previous);
  const comparable = (!full || previousFields?.resetsAt) && Number.isFinite(previous?.resetsAt) && Number.isFinite(incoming.resetsAt);
  if (comparable && incoming.resetsAt < previous.resetsAt) return previous;
  const used = incoming.usedPercent;
  const reset = incoming.resetsAt;
  const newPeriod = comparable && reset > previous.resetsAt;
  // Track explicit fields per reading. An expired window and the undated
  // usage it carries can have different sources for the same metadata.
  const recordFields = reading => {
    if (!full && explicitFields) explicitFields.set(reading, {
      resetsAt: reset != null || previousFields?.resetsAt,
      windowDurationMins: incoming.windowDurationMins != null || (!newPeriod && previousFields?.windowDurationMins),
      // When the only date came from before this poll, its live peak
      // includes old usage. Keep the poll's own undated peak separately.
      // Either an event or the reply can confirm the newer reset first.
      undated: reset == null && previous?.resetsAt != null && !previousFields?.resetsAt && !reading[afterExpiry]
        ? mergeWindow(previousFields?.undated, incoming, now, false, explicitFields) : undefined,
    });
    return reading;
  };
  if (!Number.isFinite(previous?.usedPercent) || newPeriod) return recordFields({ ...incoming, remaining: 100 - used, at: now });

  // Out-of-order observations cannot replenish a window without a confirmed reset.
  const usedPercent = Math.max(previous.usedPercent, used);
  const metadata = key => full && previousFields?.[key] ? previous[key] ?? incoming[key] : incoming[key] ?? previous[key];
  const reading = {
    ...(full ? previous : incoming), usedPercent, remaining: 100 - usedPercent, at: full ? previous.at : now,
    resetsAt: metadata('resetsAt'), windowDurationMins: metadata('windowDurationMins'),
  };
  // A delayed period may itself have expired before the undated event.
  // Keep that event separate from usage explicitly dated to the old period.
  if (previous.resetsAt == null && reset != null && reset * 1000 <= previous.at) {
    reading[afterExpiry] = previous;
  } else if (Number.isFinite(previous.resetsAt) && previous.resetsAt * 1000 <= now) {
    if (reset == null) reading[afterExpiry] = mergeWindow(previous[afterExpiry], incoming, now, full, explicitFields);
    else if (previous[afterExpiry]) reading[afterExpiry] = previous[afterExpiry];
  }
  return recordFields(reading);
}

// Pure quota policy. No model calls, clocks, network or filesystem access.
export class LimitMonitor {
  constructor(config, saved = {}) {
    this.config = config;
    this.buckets = new Map();
    // A read-only live check must never change the reviewed task in memory.
    this.sent = structuredClone(saved.sent || {});
    this.expected = { ...saved.expected };
    this.ordinaryUsageBlocked = saved.ordinaryUsageBlocked === true;
    this.deniedReads = new WeakSet();
    this.health = null;
    this.weekday = config.weekdayThresholds && weekdayFormatter(config.weekdayThresholds.timeZone);
  }
  evaluateDayChange(now) {
    if (this.weekday && this.weekday.format(now).toLowerCase() !== this.lastWeekday) return this.evaluate(now);
    return null;
  }
  recordDenial(updates) {
    this.ordinaryUsageBlocked = true;
    if (updates) this.deniedReads.add(updates);
  }
  ingest(payload, now, full = false, updates) {
    // A reply already in flight can predate an explicit denial. Only a
    // subsequent full read can confirm recovery. Older servers omit this field.
    if (payload?.ordinaryUsageAllowed === false) {
      this.recordDenial(updates);
    } else if (full && payload?.ordinaryUsageAllowed === true && !this.deniedReads.has(updates)) {
      this.ordinaryUsageBlocked = false;
    }
    const map = payload?.rateLimitsByLimitId;
    const incoming = map != null && !record(map) ? [[null, null]] : Object.entries(map ?? {});
    const legacy = payload?.rateLimits;
    if (!incoming.length && legacy != null) incoming.push([legacy.limitId ?? 'codex', legacy]);
    // A sparse event supersedes only the fields it supplied. Seed the full
    // read with those observations, retaining their original freshness times.
    if (full) this.buckets = new Map(updates);
    for (const [id, value] of incoming) {
      // An unidentified pool cannot be excluded by name or saved as a
      // window key. Hold through overlapping replies until a clean read.
      if (typeof id !== 'string' || id !== id.trim() || !/^.+$/.test(id)) {
        this.buckets.set(invalidPool, true);
        if (!full) updates?.set(invalidPool, true);
        continue;
      }
      const bucket = this.buckets.get(id) || { windows: {} };
      const changed = !full && updates ? updates.get(id) || { windows: {}, explicitFields: new WeakMap() } : null;
      this.buckets.set(id, bucket);
      if (changed) updates.set(id, changed);
      if (!record(value)) {
        // Keep the observed pool and any prior windows until a clean read.
        bucket.invalid = true;
        if (changed) changed.invalid = true;
        continue;
      }
      for (const key of windowNames) {
        const raw = key === 'individual' ? value.individualLimit : value[key];
        if (raw == null) continue;
        if (key === 'individual' && raw.limit === 'unlimited') {
          // Codex sends 100% for compatibility when there is no spend cap.
          // Only a full read without an overlapping cap can retire a known one.
          bucket.uncapped = true;
          if (changed) changed.uncapped = true;
          if (full && !bucket.invalid && !bucket.windows.individual) {
            delete this.expected[`${id}/individual`];
            delete this.sent[`${id}/individual`];
          }
          continue;
        }
        // Unrecognized fields must never override the monitor's identity,
        // validity or severity, or become part of a saved reading.
        const w = key === 'individual' ? {
          usedPercent: typeof raw.remainingPercent === 'number' ? 100 - raw.remainingPercent : NaN,
          resetsAt: raw.resetsAt, windowDurationMins: null,
        } : {
          usedPercent: raw.usedPercent, resetsAt: raw.resetsAt,
          windowDurationMins: Number.isSafeInteger(raw.windowDurationMins) && raw.windowDurationMins > 0
            ? raw.windowDurationMins : null,
        };
        // A valid reading establishes the window even if an overlapping
        // malformed event keeps this check on hold. Bad data alone cannot.
        const valid = validReading(w);
        if (valid) this.expected[`${id}/${key}`] = true;
        const previous = bucket.windows[key];
        let reading = valid
          ? mergeWindow(previous, w, now, full, full ? bucket.explicitFields : changed?.explicitFields)
          : invalidWindow(previous, now, changed?.explicitFields);
        if (reading === previous) {
          // A reset from before the request can reject an event whose period
          // is still current in the reply. Keep it separate from live usage.
          if (changed && !changed.explicitFields.get(previous)?.resetsAt) {
            changed.delayed ??= {};
            changed.delayed[key] = mergeWindow(changed.delayed[key], w, now, false, changed.explicitFields);
          }
          continue;
        }
        if (changed?.delayed?.[key] && valid) {
          // A correction may still select the delayed period. Until a
          // dated event settles it, both candidates need the new sample.
          if (w.resetsAt != null) delete changed.delayed[key];
          else changed.delayed[key] = mergeWindow(changed.delayed[key], w, now, false, changed.explicitFields);
        }
        const delayed = full && bucket.delayed?.[key];
        if (delayed && valid) {
          delete bucket.delayed[key];
          if (w.resetsAt == null || w.resetsAt === delayed.resetsAt) {
            reading = mergeWindow(delayed, { ...reading, resetsAt: w.resetsAt }, now, true, bucket.explicitFields);
          } else if (w.resetsAt < delayed.resetsAt) {
            // Neither the last poll nor the new reply confirms the event's
            // period. Wait for one consistent read before starting a turn.
            reading.invalid = true;
          }
        }
        if (full && previous) {
          // A reply can correct the inherited date backwards, placing an
          // undated event after the corrected expiry. Let it survive until
          // the next period is confirmed, even across a delayed merge.
          const sample = undatedUsage(previous, bucket.explicitFields);
          if (valid && sample && Number.isFinite(reading.resetsAt) && reading.resetsAt * 1000 <= sample.at) {
            reading[afterExpiry] = sample;
          }
          if (previous.invalid) reading.invalid = true;
        }
        bucket.windows[key] = reading;
        if (changed) changed.windows[key] = reading;
      }
      for (const key of ['spendControlReached', 'rateLimitReachedType']) {
        if (!full && value[key] == null) continue;
        if (full && bucket[key]) continue; // Preserve an overlapping account block.
        bucket[key] = value[key] ?? null;
        if (changed) changed[key] = bucket[key];
      }
    }
    if (full && updates) {
      // A missing reply cannot resolve conflicting dates, even if a sparse
      // event supplied a percentage for the same window.
      for (const bucket of updates.values()) {
        for (const key of Object.keys(bucket.delayed ?? {})) {
          bucket.windows[key] = invalidWindow(bucket.windows[key], now);
        }
      }
    }
    return this.evaluate(now);
  }
  evaluate(now) {
    const windows = [], issues = [], actions = [];
    const weekday = this.weekday?.format(now).toLowerCase();
    this.lastWeekday = weekday;
    const profile = this.config.weekdayThresholds;
    const dayThresholds = profile?.days[weekday];
    const rules = { ...this.config.windowThresholds, global: this.config, weekday: dayThresholds, mode: this.config.mode };
    const fiveHourThresholds = dayThresholds ?? rules.fiveHour ?? this.config;
    let blocked = this.ordinaryUsageBlocked;
    const ids = this.config.limitIds.includes('*') ? [...new Set([...this.buckets.keys(), ...Object.keys(this.expected).map(key => key.slice(0, key.lastIndexOf('/')))])] : this.config.limitIds;
    if (this.buckets.has(invalidPool)) issues.push('Invalid quota pool data');
    if (!ids.length) issues.push('No limit buckets available');
    for (const id of ids) {
      if (id === invalidPool) continue;
      const bucket = this.buckets.get(id);
      // An account can deny access without reporting a metered window.
      if (bucket?.spendControlReached || bucket?.rateLimitReachedType) blocked = true;
      if (!bucket || bucket.invalid || (!bucket.uncapped && !Object.keys(bucket.windows).length)) {
        issues.push(`${id}: limit data unavailable`); continue;
      }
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
        const { warningRemaining, handoffRemaining, severity } = resolveWindowPolicy(name, w, rules);
        windows.push({ ...w, key, severity, profiled });
        const old = this.sent[key];
        // A sparse warning can acquire its reset later. Record it without
        // repeating the warning so that the next period can rearm it.
        if (old && old.reset == null && Number.isFinite(w.resetsAt)) old.reset = w.resetsAt;
        const newPeriod = old && Number.isFinite(w.resetsAt) && Number.isFinite(old.reset) && w.resetsAt > old.reset;
        if (newPeriod || w.usedPercent + warningRemaining + 2 < 100 || (this.config.mode === 'pause' && !severity)) delete this.sent[key];
        else if (old?.severity === 'handoff' && severity !== 'handoff' &&
                 (old.handoffRemaining ?? this.config.handoffRemaining) !== handoffRemaining) {
          // A weekday or a corrected duration can relax a queued handoff.
          old.severity = 'warning';
        }
        const sent = this.sent[key];
        if (severity && (!sent || (severity === 'handoff' && sent.severity === 'warning'))) {
          actions.push({ key, severity, remaining: w.remaining, resetsAt: w.resetsAt ?? null });
          this.sent[key] = { severity, reset: w.resetsAt ?? null };
          if (profiled || handoffRemaining !== this.config.handoffRemaining) this.sent[key].handoffRemaining = handoffRemaining;
        }
      }
    }
    if (!blocked && !windows.length && !issues.length) issues.push('No metered quota windows available');
    const health = issues.length ? 'unknown' : blocked ? 'blocked' : 'fresh';
    if (health !== this.health && health !== 'fresh') {
      const reason = this.ordinaryUsageBlocked ? 'Ordinary usage blocked pending account confirmation'
        : blocked ? 'Account reports a reached limit' : issues.join('; ');
      actions.push({ key: 'data', severity: 'handoff', reason });
    }
    this.health = health;
    const result = { health, windows, issues, actions, canStart: health === 'fresh' && windows.length > 0 && windows.every(w => w.severity !== 'handoff') };
    // Data quality is independent of an explicit denial. A partial read can
    // be unknown and still contain a definitive reason to hold a prompt.
    if (blocked) result.blocked = true;
    if (profile) {
      const { warningRemaining, handoffRemaining } = fiveHourThresholds;
      result.fiveHourPolicy = { weekday, timeZone: profile.timeZone, fallback: !dayThresholds, warningRemaining, handoffRemaining };
      if (this.config.mode === 'pause') result.fiveHourPolicy.pauseAtWarning = true;
    }
    return result;
  }

  discardQueuedWarning({ key }) {
    // The controller already excluded keys with a replacement action.
    // The withdrawn notice can have gained or lost a reset while queued.
    delete this.sent[key];
  }
  rearmHandoffs(windows) {
    // A safe preflight still keeps warning suppression for the same window.
    for (const { key } of windows) {
      if (this.sent[key]?.severity === 'handoff') this.sent[key].severity = 'warning';
    }
  }
  saved() { return { sent: this.sent, expected: this.expected, ordinaryUsageBlocked: this.ordinaryUsageBlocked }; }
}

// Match the threshold comparison with the original usage. Subtracting a
// second time can manufacture a difference even for an exact decimal.
export function percentage(remaining, used) {
  const rounded = Number(remaining.toFixed(8));
  const sum = Number.isFinite(used) ? rounded + used : 100;
  const relation = sum === 100 ? '' : sum < 100 ? '>' : '<';
  return relation + rounded + '%';
}

export function formatFiveHourPolicy(policy) {
  if (!policy) return null;
  const { weekday, timeZone, fallback, warningRemaining, handoffRemaining } = policy;
  if (typeof weekday !== 'string' || typeof timeZone !== 'string' || typeof fallback !== 'boolean' ||
      !Number.isFinite(warningRemaining) || !Number.isFinite(handoffRemaining)) return null;
  const source = fallback ? 'fallback' : 'weekday profile';
  const policyLabel = policy.pauseAtWarning ? `pause at ${warningRemaining}%`
    : `warn at ${warningRemaining}% | handoff at ${handoffRemaining}%`;
  return `5h thresholds (${weekday}, ${timeZone}, ${source}) | ${policyLabel}`;
}
