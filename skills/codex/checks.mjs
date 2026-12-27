import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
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
  // for another checkpoint every minute during a long turn.
  return (readSmallJson(file) ?? []).filter(r => r && /^[a-f0-9]{64}$/.test(r.key) &&
    ['ok', 'unknown', 'warning', 'pause'].includes(r.level) && typeof r.tool === 'boolean' &&
    Number.isFinite(r.at) && r.at <= now && now - r.at < 6 * 3600000)
    .map(({ key, at, level, tool, alert, activationOnly }) => ({
      key, at, level, tool, alert: ['warning', 'pause'].includes(alert) ? alert : undefined,
      activationOnly: activationOnly === true,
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
    const previous = rows.find(row => row.key === key);
    if (tool && previous) {
      // Retry an unavailable preflight once, then return to the usual cadence.
      const interval = !previous.tool && previous.level === 'unknown' ? 3000 : 60000;
      const afterWarning = !previous.tool && previous.level === 'warning';
      if (!afterWarning && now() - previous.at < interval) return { skip: true, release };
    }
    return {
      release,
      activationOnly: previous?.activationOnly,
      notified: level => previous?.level === level || previous?.alert === level,
      remember(level, activationOnly) {
        // Other chats may have finished during the live read. Serialize only
        // this short merge, never the network operation or prompt admission.
        const unlock = claim(join(dir, '.updating'), 16);
        if (!unlock) return;
        try {
          const at = now();
          const rows = recent(file, at).filter(r => r.key !== key);
          // An outage is not a recovery. Carry the last alert across it.
          const alert = tool && level === 'unknown'
            ? previous?.alert ?? (['warning', 'pause'].includes(previous?.level) ? previous.level : undefined)
            : undefined;
          atomicJson(file, [{ key, at, level, tool, alert, activationOnly }, ...rows.slice(0, 15)]);
        } finally { unlock(); }
      },
    };
  } catch {
    release?.();
    return {};
  }
}
