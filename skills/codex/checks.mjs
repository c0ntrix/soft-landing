import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pluginDirectory } from '../soft-landing/app/src/config.js';
import { readSmallJson } from '../soft-landing/app/src/inputs.js';
import { atomicJson } from '../soft-landing/app/src/store.js';

// Both markers use only the chat hash. A turn ID isn't always available.
function markerPath(dir, session, prefix, create) {
  if (!/^[a-f0-9]{64}$/.test(session) || !dir) throw new Error('Missing chat identity or plugin data');
  dir = pluginDirectory(dir);
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const root = lstatSync(dir, { throwIfNoEntry: false });
  if (!root) return;
  if (!root.isDirectory()) throw new Error('Invalid plugin data directory');
  return join(dir, prefix + session);
}

// An explicit invitation lasts for this conversation, including a resume.
export function chatEnabled(dir, session, invite) {
  const marker = markerPath(dir, session, 'active-', invite);
  if (!marker) return false;
  if (invite) mkdirSync(marker, { recursive: true, mode: 0o700 });
  const entry = lstatSync(marker, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('Invalid chat marker');
  return Boolean(entry);
}

// A weekly reset can outlast the turn cache. Keep one empty marker per
// interrupted chat. Only the first admitted prompt can remove it.
export function rememberPause(dir, session) {
  try {
    const marker = markerPath(dir, session, 'paused-', true);
    // A pre-existing marker may be damaged. Offer the explicit recovery
    // prompt unless this check could create its own empty directory.
    mkdirSync(marker, { mode: 0o700 });
    return true;
  } catch { return false; }
}

export function takePause(dir, session) {
  try {
    const marker = markerPath(dir, session, 'paused-', false);
    if (!marker || !lstatSync(marker, { throwIfNoEntry: false })?.isDirectory()) return false;
    rmdirSync(marker);
    return true;
  } catch { return false; }
}

// An empty directory gives concurrent hook processes an exclusive claim. The
// host kills hooks at nine seconds. A crashed process must not silence a turn.
function claim(path, retries = 0) {
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(path, { mode: 0o700 });
      return () => { try { rmdirSync(path); } catch { /* Expires after a crash. */ } };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      if (!info.isDirectory()) throw error;
      const age = Date.now() - info.mtimeMs;
      if (age > 10000 || age < -10000) {
        try { rmdirSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        continue;
      }
      if (attempt >= retries) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

function recent(file, now) {
  // Keep the last notice longer than the polling interval to avoid asking
  // for another save every minute during a long turn.
  return (readSmallJson(file) ?? []).filter(r => r && /^[a-f0-9]{64}$/.test(r.key) &&
    ['ok', 'unknown', 'warning', 'pause', 'held'].includes(r.level) && typeof r.tool === 'boolean' &&
    Number.isFinite(r.at) && r.at <= now && now - r.at < 6 * 3600000)
    .map(({ key, at, level, tool, alert, activationOnly, recheck, revision }) => ({
      key, at, level, tool, alert: ['warning', 'pause'].includes(alert) ? alert : undefined,
      activationOnly: activationOnly === true, recheck: recheck === true || undefined,
      revision: Number.isSafeInteger(revision) ? revision : 0,
    }));
}

// Only after-tool events may skip a read. Never use cached quota to decide
// whether a prompt runs. Missing or damaged storage costs an extra check.
export function beginCheck(dir, key, tool, now) {
  if (!key || !dir) return {};
  let release;
  try {
    dir = pluginDirectory(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return {};
    if (tool) {
      release = claim(join(dir, '.checking-' + key));
      if (!release) return { skip: true };
    }
    let file = join(dir, 'recent-checks.json');
    let rows;
    try { rows = recent(file, now()); }
    catch {
      // Preserve a damaged or unexpected file. Rebuild the throttle once
      // instead of starting another app-server for every command in a turn.
      file = join(dir, 'recent-checks.recovered.json');
      rows = recent(file, now());
    }
    // Even after eviction, a held prompt must invalidate an in-flight
    // check. Its marker alone says nothing about whether work began.
    const task = row => row?.level === 'held' ? undefined : row;
    const initial = rows.find(row => row.key === key);
    let previous = task(initial);
    let overlap = false;
    const sent = level => previous?.level === level || previous?.alert === level;
    if (tool && previous && !previous.recheck) {
      // Retry an unavailable preflight once, then return to the usual cadence.
      const interval = !previous.tool && previous.level === 'unknown' ? 3000 : 60000;
      const afterWarning = !previous.tool && previous.level === 'warning';
      if (!afterWarning && now() - previous.at < interval) return { skip: true, release };
    }
    return {
      release,
      get activationOnly() { return previous?.activationOnly; },
      notified: level => sent(level) || (overlap && level === 'warning' && sent('pause')),
      remember(level, activationOnly, nearWarning = false) {
        // Other chats may have finished during the live read. Serialize only
        // this short merge, never the network operation or prompt admission.
        const unlock = claim(join(dir, '.updating'), 16);
        if (!unlock) return;
        try {
          const at = now();
          const current = recent(file, at);
          const latest = current.find(r => r.key === key);
          const active = task(latest);
          const rows = current.filter(r => r.key !== key);
          // A second held steer can write identical data in the same millisecond.
          // Its request for a fresh check must outlast an in-flight reply.
          const revision = (latest?.revision ?? 0) + 1;
          const update = row => atomicJson(file, [{ ...row, revision }, ...rows.slice(0, 15)]);
          // Either hook can finish first. Check for an alert it already
          // delivered before deciding whether to ask for a save again.
          if (latest && !isDeepStrictEqual(latest, initial)) {
            previous = active;
            overlap = true;
          }
          // Codex can submit several messages in one turn. A blocked steer
          // never delivered a pause to the model. A standalone check during
          // work didn't deliver a save request either. Keep the task and
          // its last actual notice, and let the next tool check immediately.
          if (!tool && (level === 'pause' || (activationOnly && active && !active.activationOnly))) {
            update(active ? { ...active, recheck: true } : { key, at, tool, level: 'held', recheck: true });
            return;
          }
          // A delayed reply cannot establish recovery. Keep the stronger
          // notice until the next tool checks again. A real prompt after
          // setup starts work and still needs its own save request.
          if (overlap && active && (tool || !active.activationOnly)) {
            const alert = ['warning', 'pause'].includes(level) && !sent('pause') ? level : active.alert;
            update({ ...active, alert, recheck: true });
            return;
          }
          // An outage is not a recovery. Carry the last alert across it.
          const alert = level === 'unknown' && (tool || !previous?.activationOnly)
            ? previous?.alert ?? (['warning', 'pause'].includes(previous?.level) ? previous.level : undefined)
            : undefined;
          // A warning first seen on the early tool poll gets the same
          // single escalation check as a prompt warning. Never chain polls.
          const extra = tool && previous?.recheck && previous.level === 'ok' &&
            at - previous.at < 60000;
          const early = extra && !previous.tool;
          const recheck = overlap || (!tool && nearWarning) || (early && (level === 'warning' || nearWarning));
          // An extra healthy or failed sample must not postpone the regular poll.
          const sampledAt = extra && (level === 'ok' || level === 'unknown') ? previous.at : at;
          update({ key, at: sampledAt, level, tool, alert, activationOnly, recheck: recheck || undefined });
        } finally { unlock(); }
      },
    };
  } catch {
    release?.();
    return {};
  }
}
