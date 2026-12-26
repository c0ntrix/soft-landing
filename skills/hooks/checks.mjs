import { constants, lstatSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { atomicJson } from '../soft-landing/app/src/store.js';

export function readSmall(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.size > 16384) throw new Error('Invalid settings or cache');
  return JSON.parse(readFileSync(file, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW }).replace(/^\uFEFF/, ''));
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
  return (readSmall(file) ?? []).filter(r => r && /^[a-f0-9]{64}$/.test(r.key) &&
    ['ok', 'unknown', 'warning', 'pause'].includes(r.level) && typeof r.tool === 'boolean' &&
    Number.isFinite(r.at) && r.at <= now && now - r.at < 6 * 3600000)
    .map(({ key, at, level, tool }) => ({ key, at, level, tool }));
}

// Only after-tool events may skip a read. Never use cached quota to decide
// whether a prompt runs. Missing or damaged storage costs an extra check.
export function beginCheck(dir, key, tool, now) {
  if (!key || !dir || !isAbsolute(dir)) return {};
  let release;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return {};
    if (tool) {
      release = claim(join(dir, '.checking-' + key));
      if (!release) return { skip: true };
    }
    const file = join(dir, 'recent-checks.json');
    const previous = recent(file, now()).find(row => row.key === key);
    if (tool && previous) {
      const interval = previous.level === 'unknown' ? 3000 : 60000;
      const afterWarning = !previous.tool && previous.level === 'warning';
      if (!afterWarning && now() - previous.at < interval) return { skip: true, release };
    }
    return {
      release, previous: previous?.level,
      remember(level) {
        // Other chats may have finished during the live read. Serialize only
        // this short merge, never the network operation or prompt admission.
        const unlock = claim(join(dir, '.updating'), 16);
        if (!unlock) return;
        try {
          const at = now();
          const rows = recent(file, at).filter(r => r.key !== key);
          atomicJson(file, [{ key, at, level, tool }, ...rows.slice(0, 15)]);
        } finally { unlock(); }
      },
    };
  } catch {
    release?.();
    return {};
  }
}
