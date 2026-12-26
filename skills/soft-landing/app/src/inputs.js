import { constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';

// JSON.parse keeps the last duplicate, which could discard a restriction.
// For an already parsed JSON object, count member separators outside strings
// and compare with the surviving keys. Escaped spellings count the same way.
export function jsonFieldError(text, value, { flat = false } = {}) {
  let root = 0, nested = 0, depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ':') {
      if (depth === 1) root++;
      else nested++;
    }
  }
  if (root !== Object.keys(value).length) return 'root';
  if (!nested) return;
  if (flat) return 'nested';
  // Even a small message can nest metadata too deeply for a recursive walk.
  const pending = Object.values(value);
  while (pending.length && nested) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    const array = Array.isArray(node);
    const children = array ? node : Object.values(node);
    if (!array) nested -= children.length;
    for (const child of children) if (child && typeof child === 'object') pending.push(child);
  }
  if (nested) return 'nested';
}

// Settings, locks and saved tasks are objects. The hook cache is an array.
export function parseStoredJson(text) {
  const value = JSON.parse(text);
  if (value && typeof value === 'object' && !Array.isArray(value) && jsonFieldError(text, value)) {
    throw new SyntaxError('Duplicate JSON field. Include each field only once.');
  }
  return value;
}

// Hooks read only two small JSON files from their own profile and cache.
export function readSmallJson(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.size > 16384) throw new Error('Invalid settings or cache');
  const flag = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  return parseStoredJson(readFileSync(file, { encoding: 'utf8', flag }).replace(/^\uFEFF/, ''));
}

function pathError(error, label, path) {
  const missing = error.code === 'ENOENT' || error.code === 'ENOTDIR';
  const denied = error.code === 'EACCES' || error.code === 'EPERM';
  if (!missing && !denied) return error;
  const help = missing ? 'not found. Check the full path' : 'is inaccessible. Check your permissions';
  return new Error(`${label} ${help} for "${path}".`, { cause: error });
}

export function projectFolder(path) {
  try {
    // Let the filesystem resolve nested symlinks before evaluating '..'.
    const cwd = realpathSync.native(path);
    if (!statSync(cwd).isDirectory()) throw new Error('Choose a project folder instead of an individual file.');
    return cwd;
  } catch (error) { throw pathError(error, 'Project folder', path); }
}

// A checkout can move or be replaced without changing its path. Keep the
// selected directory and any launch alias bound for this connection.
export function bindProject(path) {
  const cwd = projectFolder(path);
  const identity = () => {
    const info = statSync(cwd, { bigint: true });
    if (!info.isDirectory() || !info.ino) throw new Error('Cannot identify the selected project folder.');
    return [info.dev, info.ino, info.birthtimeNs].join(':');
  };
  const id = identity();
  let valid = true;
  function unchanged() {
    if (!valid) return false;
    try { valid = realpathSync.native(path) === cwd && identity() === id; }
    catch { valid = false; }
    return valid;
  }
  return { cwd, id, unchanged };
}

export function checkedFolder(selected) {
  if (!selected.unchanged()) throw new Error('The project folder changed or is unavailable. Select it again.');
  return selected.cwd;
}

export function readInputFile(path, label) {
  try {
    if (!statSync(path).isFile()) throw new Error(`${label} must be a regular file. Check "${path}".`);
    return readFileSync(path, 'utf8');
  } catch (error) { throw pathError(error, label, path); }
}
