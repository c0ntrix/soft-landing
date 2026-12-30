import { randomUUID } from 'node:crypto';
import { constants, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claudeEventLimitMiB, validateConfig } from './config.js';
import { percentage } from './limits.js';
import { sameWorkspace } from './profile.js';
import { atomicJson } from './store.js';

const labels = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' };
const quotaFile = name => /^quota-[a-f0-9-]{36}\.json$/.test(name);
// The longest supported spend period is a month. Reject millisecond timestamps.
const maxWindowMs = 32 * 24 * 60 * 60 * 1000;
const maxEventBytes = claudeEventLimitMiB * 1024 * 1024;
const unavailable = 'Soft Landing | quota unavailable | no automatic pause';
const saveTool = 'mcp__soft-landing__save_checkpoint';

function readJson(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.size > 16384) throw new Error('Invalid session file');
  const flag = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  return JSON.parse(readFileSync(file, { flag, encoding: 'utf8' }));
}

// Claude's cwd follows cd. The MCP server stays bound to the launch project.
function inProject(root, cwd, projectDir) {
  if (![root, cwd].every(path => typeof path === 'string' && isAbsolute(path))) return false;
  if (projectDir !== undefined && !sameWorkspace(root, projectDir)) return false;
  try {
    const base = realpathSync.native(root);
    const current = realpathSync.native(cwd);
    return (current === base || current.startsWith(join(base, sep))) && statSync(current).isDirectory();
  } catch { return false; }
}

const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function reading(key, raw, now, progress = raw) {
  const { used_percentage: used, resets_at: reset } = raw ?? {};
  const { at, requests, apiMs } = progress ?? {};
  if (!Number.isFinite(used) || used < 0 || (used > 100 && key !== 'spend_limit') ||
      !Number.isSafeInteger(reset) || reset * 1000 <= now || reset * 1000 - now > maxWindowMs ||
      !Number.isSafeInteger(at) || at > now) return;
  return { used_percentage: Math.min(100, used), resets_at: reset, at, requests: counter(requests), apiMs: counter(apiMs) };
}

const maximum = (a, b) => a === undefined || b > a ? b : a;

function retainCounters(value, baseline, next, baselineOnly) {
  const current = value.seen ?? value;
  // A missing counter on a new observation is no longer comparable. When
  // it returns it may describe the same response, so establish a new baseline.
  const replaceMissing = baselineOnly || value === next;
  const retain = key => replaceMissing && next[key] === undefined ? undefined : maximum(baseline[key], next[key]);
  const requests = retain('requests'), apiMs = retain('apiMs');
  if (requests === current.requests && apiMs === current.apiMs) return value;
  return { ...value, seen: { at: next.at, requests, apiMs } };
}

// A redraw may add a missing counter, or report only one of the two. Keep
// both baselines even when the reported usage cannot refresh the reading.
function mergeReading(old, next, config, baselineOnly = false) {
  if (!next) return old;
  if (!old || next.resets_at > old.resets_at) return baselineOnly ? old : next;
  if (next.resets_at < old.resets_at) return old;
  const last = old.warning ?? old.correction ?? old;
  const baseline = last.seen ?? last;
  const advanced = !baselineOnly && (next.requests !== undefined && baseline.requests !== undefined
    ? next.requests > baseline.requests : next.apiMs > baseline.apiMs);
  const replace = !baselineOnly && (next.used_percentage > old.used_percentage ||
    (advanced && next.used_percentage === old.used_percentage));
  // Keep the peak and at most one newer confirmation per severity.
  // A later pause outlasts an earlier warning, but not the reverse.
  const corrected = advanced && next.used_percentage + config.warningRemaining >= 100;
  const latest = retainCounters(replace || corrected ? next : last, baseline, next, baselineOnly);
  if (latest === last) return old;
  if (replace || latest.used_percentage === old.used_percentage) return latest;

  // If a correction replaces another, retain the counter that confirmed it
  // on the preceding reading so the same comparison survives a replay.
  const pause = latest.used_percentage + config.handoffRemaining >= 100;
  const previous = !pause && old.correction ? old.correction : old;
  const seen = corrected && previous !== last
    ? { at: baseline.at, requests: baseline.requests, apiMs: baseline.apiMs } : previous.seen;
  if (pause) return { ...old, seen, correction: latest, warning: undefined };
  if (old.correction) return { ...old, correction: { ...old.correction, seen }, warning: latest };
  return { ...old, seen, warning: latest };
}

// A concurrent status process may have merged and removed a listed snapshot.
// Retry the whole read so a missing file cannot silently drop a window.
function snapshots(dir) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const names = readdirSync(dir);
    const files = names.filter(quotaFile).map(name => join(dir, name));
    try {
      const records = files.map(readJson);
      if (!records.includes(undefined)) return { files, records, names };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error('Quota changed during read');
}

function observe(dir, policy, settings, status, timestamp) {
  const { sessionId, cwd } = policy;
  const { files, records, names } = snapshots(dir);
  const previous = records.filter(record => record?.sessionId === sessionId && record.cwd === cwd);
  // A snapshot published during the read must not look future-dated.
  const now = timestamp ?? Date.now();
  const progress = { at: now, requests: status?.prompt_cache?.requests, apiMs: status?.cost?.total_api_duration_ms };
  const windows = {};
  let updated = false, episode, stale = false, limiting;
  for (const key of Object.keys(labels)) {
    const config = (key === 'five_hour' ? settings.windowThresholds?.fiveHour :
      key === 'seven_day' ? settings.windowThresholds?.weekly : undefined) ?? settings;
    // Replay counter-only changes at their own times. Attributing them to
    // the original reading could hide a concurrent confirmation.
    const prior = previous.flatMap(record => {
      const window = record.windows?.[key];
      return [window, window?.correction, window?.warning].flatMap(raw => [
        { value: reading(key, raw, now), episode: record.episode, baselineOnly: false },
        { value: raw?.seen && reading(key, raw, now, raw.seen), baselineOnly: true },
      ]);
    }).filter(item => item.value).sort((a, b) => a.value.at - b.value.at || a.baselineOnly - b.baselineOnly);
    let old;
    for (const { value, baselineOnly } of prior) old = mergeReading(old, value, config, baselineOnly);
    const reported = reading(key, status?.rate_limits?.[key], now, progress);
    const merged = mergeReading(old, reported, config);
    if (!merged) continue;
    if (merged !== old) updated = true;
    // Keep stale readings only to recognize later redraws, never to block.
    windows[key] = merged;
    const value = [merged, merged.correction, merged.warning].find(item => item && now - item.at < settings.staleSeconds * 1000);
    if (!value) { stale = true; continue; }
    for (const { value: before, episode: id } of prior) {
      if (before.resets_at !== value.resets_at || before.used_percentage + config.warningRemaining < 100 ||
          !Number.isSafeInteger(id)) continue;
      if (episode === undefined || names.includes(`warned-${id}`)) episode = id;
    }
    const used = value.used_percentage;
    const urgency = used + config.handoffRemaining >= 100 ? 2 : used + config.warningRemaining >= 100 ? 1 : 0;
    if (!limiting || urgency > limiting.urgency || (urgency === limiting.urgency && used > limiting.used)) {
      const cached = !reported || value.at !== reported.at || value.resets_at !== reported.resets_at ||
        value.used_percentage !== reported.used_percentage;
      limiting = { key, used, urgency, cached };
    }
  }
  const warning = limiting?.urgency > 0;
  episode ??= now;
  if (updated) {
    // Publish before retiring only the snapshots we merged. Overlapping writers
    // leave both results visible until the next update, even after a crash.
    const name = `quota-${randomUUID()}.json`;
    atomicJson(join(dir, name), { sessionId, cwd, windows, episode: warning ? episode : undefined });
    for (const file of files) rmSync(file, { force: true });
    // Keep the delayed status line consistent with the next hook.
    if (readdirSync(dir).some(other => other !== name && quotaFile(other))) {
      return observe(dir, policy, settings, null, timestamp);
    }
  }
  if (!limiting) return { stale };
  const pause = limiting.urgency === 2;
  const detail = `${labels[limiting.key]} ${percentage(100 - limiting.used, limiting.used)} left`;
  return { detail, pause, warning, episode, stale, cached: limiting.cached };
}

function requestCheckpoint(dir, episode, hookEventName, detail) {
  // Hooks can overlap. Claim the warning without rewriting a newer snapshot.
  try { writeFileSync(join(dir, `warned-${episode}`), '', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code === 'EEXIST') return {}; throw error; }
  const additionalContext = `Soft Landing quota warning (last reported ${detail}). For unsaved progress, call ${saveTool}. ` +
    'Include goal, completed, open, files, tests and nextStep. Put unconfirmed actions in uncertain. ' +
    'Verify before retrying. Omit secrets. Report the returned ID or say if the save failed.';
  const systemMessage = 'Soft Landing asked Claude to save progress. Look for an ID starting with portable- and verify it in menu 4.';
  return { systemMessage, hookSpecificOutput: { hookEventName, additionalContext } };
}

export function claudeEvent(dir, mode, input, now, hookProject) {
  if (!isAbsolute(dir) || !lstatSync(dir).isDirectory()) throw new Error('Invalid session folder');
  const policy = readJson(join(dir, 'policy.json'));
  const { sessionId, cwd, ...thresholds } = policy;
  const config = validateConfig(thresholds);
  const event = input?.hook_event_name;
  const status = mode === 'status';
  const projectDir = status ? input?.workspace?.project_dir : hookProject;
  if (!sessionId || typeof sessionId !== 'string' || input?.session_id !== sessionId ||
      input.agent_id != null || !inProject(cwd, input.cwd, projectDir)) return status ? unavailable : {};
  if (!status && (mode !== 'hook' || !['PostToolBatch', 'UserPromptSubmit'].includes(event))) return {};

  const quota = observe(dir, policy, config, status ? input : null, now);
  const { detail, pause, warning, cached, episode, stale } = quota;
  if (status) {
    if (!detail) return stale ? 'Soft Landing | quota unavailable (stale) | no automatic pause' : unavailable;
    const label = pause ? 'pause threshold reached' : warning ? 'warning' : 'quota';
    return `Soft Landing | ${label} | ${cached ? 'last reported ' : ''}${detail}${stale ? ' | other reading stale' : ''}`;
  }
  if (pause) {
    const reason = `Claude last reported ${detail}. Check quota and unconfirmed actions before continuing. ` +
      'A save may be missing. Verify its ID in Soft Landing menu 4 before switching agents. ' +
      'If missing, reopen this session after reset and ask Claude to save.';
    if (event === 'PostToolBatch') return { continue: false, stopReason: `Soft Landing paused after the tool batch. ${reason}` };
    return { decision: 'block', reason: `Soft Landing blocked this prompt. ${reason}`,
      hookSpecificOutput: { hookEventName: event, suppressOriginalPrompt: true } };
  }
  return warning ? requestCheckpoint(dir, episode, event, detail) : {};
}

async function main(dir, mode) {
  // PostToolBatch can include large, sensitive tool results. Never echo
  // malformed input, parser diagnostics or any part of the original request.
  try {
    let chunks = [], size = 0;
    for await (const chunk of process.stdin) {
      // Drain oversized events so the writer doesn't get a broken pipe.
      // A prefix cannot establish the session, project or foreground agent.
      if (!chunks) continue;
      size += chunk.length;
      if (size > maxEventBytes) chunks = null;
      else chunks.push(chunk);
    }
    if (!chunks) {
      const sizeNote = `over ${claudeEventLimitMiB} MiB`;
      const systemMessage = `Soft Landing could not check quota for this event (${sizeNote}). ` +
        'No pause requested. Check quota before continuing.';
      console.log(mode === 'status' ? `Soft Landing | quota update skipped (${sizeNote})` : JSON.stringify({ systemMessage }));
      return;
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    const output = claudeEvent(dir, mode, input, undefined, process.env.CLAUDE_PROJECT_DIR);
    console.log(mode === 'status' ? output : JSON.stringify(output));
  } catch {
    console.log(mode === 'status' ? unavailable : JSON.stringify({ systemMessage: 'Soft Landing could not check quota for this event.' }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main(...process.argv.slice(2));
}
