import { constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';

// Hooks read only two small JSON files from their own profile and cache.
export function readSmallJson(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.size > 16384) throw new Error('Invalid settings or cache');
  const flag = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  return JSON.parse(readFileSync(file, { encoding: 'utf8', flag }).replace(/^\uFEFF/, ''));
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

export function readInputFile(path, label) {
  try {
    if (!statSync(path).isFile()) throw new Error(`${label} must be a regular file. Check "${path}".`);
    return readFileSync(path, 'utf8');
  } catch (error) { throw pathError(error, label, path); }
}
