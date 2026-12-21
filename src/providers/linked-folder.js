// What a login's folder of its own shares with the user's own folder of the same program: links, by name, to what
// the user set up there. Claude Code's config folder and Codex's home are kept this way (see claude/accounts.js and
// codex/accounts.js).
import fs from 'node:fs';
import path from 'node:path';

/** Whether something is there, a link whose target is gone too. */
export function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Links each of `names` the user has in `own` into `dir`. What is in `dir` already is left as it is, and what the user
 * doesn't have is not made.
 * @param {string} dir  the login's folder
 * @param {string} own  the user's own
 * @param {readonly string[]} names
 * @param {string} [platform]
 */
export function linkShared(dir, own, names, platform = process.platform) {
  for (const name of names) {
    const target = path.join(own, name);
    const link = path.join(dir, name);
    if (!fs.existsSync(target) || exists(link)) continue;
    const isFolder = fs.statSync(target).isDirectory();
    try {
      // On Windows a folder can be joined without the rights a link needs.
      fs.symlinkSync(target, link, isFolder ? (platform === 'win32' ? 'junction' : 'dir') : 'file');
    } catch {
      // A file Windows won't link without those rights: the login goes without it.
    }
  }
}
