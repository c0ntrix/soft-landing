import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseStoredJson, readInputFile, readSmallJson } from './inputs.js';

export const claudeEventLimitMiB = 4;

/**
 * @typedef {{warningRemaining: number, handoffRemaining: number}} Thresholds
 * @typedef {Thresholds & {
 *   mode: 'finish' | 'pause', pollSeconds: number, staleSeconds: number, graceSeconds: number,
 *   limitIds: string[], sandbox: 'workspace-write' | 'read-only', model: string | null,
 *   effort: 'low' | 'medium' | 'high' | 'xhigh' | null,
 *   windowThresholds?: {fiveHour?: Thresholds, weekly?: Thresholds},
 *   weekdayThresholds: {timeZone: string, days: Partial<Record<'mon'|'tue'|'wed'|'thu'|'fri'|'sat'|'sun', Thresholds>>} | null
 * }} Config
 */

/** @type {Readonly<Config>} */
export const defaults = Object.freeze({
  warningRemaining: 20,
  handoffRemaining: 5,
  mode: 'finish',
  pollSeconds: 60,
  staleSeconds: 180,
  graceSeconds: 120,
  limitIds: ['*'],
  sandbox: 'workspace-write',
  model: null,
  effort: null,
  weekdayThresholds: null,
});
export const windowDefaults = Object.freeze({
  fiveHour: Object.freeze({ warningRemaining: 15, handoffRemaining: 5 }),
  weekly: Object.freeze({ warningRemaining: 10, handoffRemaining: 3 }),
});

const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function validateThresholds({ warningRemaining, handoffRemaining }, label = '') {
  if (!(Number.isFinite(handoffRemaining) && Number.isFinite(warningRemaining) &&
        handoffRemaining >= 0 && handoffRemaining < warningRemaining && warningRemaining <= 100)) {
    throw new Error(`${label}Use percentages from 0 to 100. The warning must be higher than the pause.`);
  }
}

export function thresholdConfig(text) {
  const match = /^(\d+(?:\.\d+)?)%?[ \t]*\/[ \t]*(\d+(?:\.\d+)?)%?$/.exec(text);
  if (!match) throw new Error('Enter warning and pause percentages as a pair, for example 30/15.');
  return validateConfig({ warningRemaining: Number(match[1]), handoffRemaining: Number(match[2]) });
}

function checkKeys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown ${label} key: ${key}`);
  }
}

// POSIX follows links before "..", while join() collapses them first.
// Resolve only through the last ".." so the data folder can still be
// created if missing or rejected by lstat if it's a symlink.
export function pluginDirectory(path) {
  if (!isAbsolute(path)) throw new Error('Expected an absolute plugin directory');
  if (process.platform === 'win32') return path;
  const parts = path.split('/');
  const parent = parts.lastIndexOf('..');
  if (parent < 0) return path;
  const prefix = realpathSync.native(parts.slice(0, parent + 1).join('/'));
  return join(prefix, ...parts.slice(parent + 1));
}

// Keep the quota check and its policy on the same profile, even if a
// wrapper starts a different Codex installation with its own home.
export function codexHome(env) {
  return env.CODEX_HOME ? pluginDirectory(env.CODEX_HOME) : join(pluginDirectory(homedir()), '.codex');
}

// Never load quota policy from the project being edited. The opt-in hooks
// and an explicit "limits --plugin" check use the same local settings.
export function pluginSettings(env) {
  try {
    const file = readSmallJson(join(codexHome(env), 'soft-landing.json'));
    if (file !== undefined) checkKeys(file, ['warningRemaining', 'handoffRemaining', 'weekdayThresholds', 'windowThresholds', 'onMentionOnly'], 'plugin');
    const { onMentionOnly = false, ...thresholds } = file ?? {};
    if (typeof onMentionOnly !== 'boolean') throw new Error('Expected true or false');
    const config = env.SOFT_LANDING_THRESHOLDS === undefined
      ? validateConfig(thresholds) : thresholdConfig(env.SOFT_LANDING_THRESHOLDS);
    return { config, onMentionOnly };
  } catch {
    throw new Error('Could not read the plugin thresholds or activation mode. Check SOFT_LANDING_THRESHOLDS or soft-landing.json.');
  }
}

export function weekdayFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
}

function validateWeekdayThresholds(profile) {
  checkKeys(profile, ['timeZone', 'days'], 'weekdayThresholds');
  if (typeof profile.timeZone !== 'string' || !/^[a-z]/i.test(profile.timeZone)) {
    throw new Error('weekdayThresholds.timeZone must be a named IANA time zone');
  }
  try { weekdayFormatter(profile.timeZone); }
  catch { throw new Error('weekdayThresholds.timeZone must be a named IANA time zone'); }
  checkKeys(profile.days, weekdays, 'weekdayThresholds.days');
  if (!Object.keys(profile.days).length) throw new Error('weekdayThresholds.days must contain at least one weekday');
  for (const [day, pair] of Object.entries(profile.days)) {
    const label = `weekdayThresholds.days.${day}`;
    checkKeys(pair, ['warningRemaining', 'handoffRemaining'], label);
    validateThresholds(pair, `${label}: `);
  }
}

/**
 * @param {Partial<Config>} [input]
 * @returns {Config}
 */
export function validateConfig(input = {}) {
  checkKeys(input, [...Object.keys(defaults), 'windowThresholds'], 'configuration');
  // Materialize the effective pairs before saving. An explicit global field
  // keeps the old pair semantics, including its defaulted other half.
  const global = Object.hasOwn(input, 'warningRemaining') || Object.hasOwn(input, 'handoffRemaining');
  const c = { ...defaults, ...input };
  for (const key of ['pollSeconds', 'staleSeconds', 'graceSeconds']) if (!Number.isFinite(c[key])) throw new Error(`Invalid ${key}`);
  validateThresholds(c);
  if (Object.hasOwn(input, 'windowThresholds')) {
    checkKeys(input.windowThresholds, Object.keys(windowDefaults), 'windowThresholds');
    for (const [name, pair] of Object.entries(input.windowThresholds)) {
      checkKeys(pair, ['warningRemaining', 'handoffRemaining'], name);
      validateThresholds(pair, name + ': ');
    }
  }
  if (!global) c.windowThresholds = { ...windowDefaults, ...input.windowThresholds };
  if (c.weekdayThresholds !== null) validateWeekdayThresholds(c.weekdayThresholds);
  if (c.pollSeconds < 10 || c.staleSeconds < c.pollSeconds * 2 || c.graceSeconds < 10 || c.graceSeconds > 3600) throw new Error('Require pollSeconds >= 10, staleSeconds >= 2*pollSeconds, graceSeconds 10..3600');
  // Node clamps an overflowing interval to 1 ms.
  if (c.pollSeconds * 1000 > 2147483647) throw new Error('pollSeconds exceeds the maximum timer interval');
  if (!['finish', 'pause'].includes(c.mode)) throw new Error('mode must be finish or pause');
  if (!['workspace-write', 'read-only'].includes(c.sandbox)) throw new Error('sandbox must be workspace-write or read-only');
  if (!Array.isArray(c.limitIds) || !c.limitIds.length || c.limitIds.some(id => typeof id !== 'string' || !id || id !== id.trim()) || new Set(c.limitIds).size !== c.limitIds.length) throw new Error('limitIds must be unique nonempty strings without surrounding spaces');
  if (c.limitIds.includes('*') && c.limitIds.length !== 1) throw new Error('Use ["*"] alone, or explicit limit IDs');
  if (c.model !== null && (typeof c.model !== 'string' || !c.model.trim())) throw new Error('model must be null or a model name');
  if (c.effort !== null && !['low', 'medium', 'high', 'xhigh'].includes(c.effort)) throw new Error('Invalid effort');
  return c;
}
// Older runs may store only part of the original global configuration.
export function savedConfig(input) {
  checkKeys(input, [...Object.keys(defaults), 'windowThresholds'], 'saved configuration');
  return validateConfig({ warningRemaining: defaults.warningRemaining, handoffRemaining: defaults.handoffRemaining, ...input });
}

export function loadConfig(path) {
  if (!path) return validateConfig();
  const text = readInputFile(path, 'Configuration file').replace(/^\uFEFF/, '');
  return validateConfig(parseStoredJson(text));
}
