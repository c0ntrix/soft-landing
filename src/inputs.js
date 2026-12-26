import { readFileSync, realpathSync, statSync } from 'node:fs';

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

export function readInputFile(path, label) {
  try {
    if (!statSync(path).isFile()) throw new Error(`${label} must be a regular file. Check "${path}".`);
    return readFileSync(path, 'utf8');
  } catch (error) { throw pathError(error, label, path); }
}
