// Git checks that keep local values out of commits: the plugin only writes a
// file git ignores, and puts back what lerd wrote into a tracked TYPO3 config
// only when nothing but lerd's change would be lost.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function git(dir, args, opts = {}) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: opts.encoding === null ? null : 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function isRepo(dir) {
  const r = git(dir, ['rev-parse', '--is-inside-work-tree']);
  return r.status === 0 && r.stdout.trim() === 'true';
}

// True when git would never commit the file: it is ignored and not tracked.
// Outside a repository there is nothing to commit it to.
function safeToWrite(dir, rel) {
  if (!isRepo(dir)) return true;
  if (git(dir, ['ls-files', '--error-unmatch', '--', rel]).status === 0) return false;
  return git(dir, ['check-ignore', '-q', '--', rel]).status === 0;
}

function isTracked(dir, rel) {
  return isRepo(dir) && git(dir, ['ls-files', '--error-unmatch', '--', rel]).status === 0;
}

function isModified(dir, rel) {
  return git(dir, ['diff', '--quiet', 'HEAD', '--', rel]).status === 1;
}

function headContent(dir, rel) {
  const r = git(dir, ['show', `HEAD:./${rel}`], { encoding: null });
  return r.status === 0 ? r.stdout : null;
}

// The state of the tracked TYPO3 settings file lerd's own env wiring writes
// into: clean, changed by lerd alone (its .before_lerd backup is what git has),
// or changed in some other way too.
function settingsState(dir, rel) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file) || !isTracked(dir, rel)) return 'untracked';
  if (!isModified(dir, rel)) return 'clean';
  const head = headContent(dir, rel);
  let backup = null;
  try {
    backup = fs.readFileSync(file + '.before_lerd');
  } catch {}
  if (head && backup && Buffer.compare(head, backup) === 0) return 'lerd';
  return 'other';
}

function restore(dir, rel) {
  const r = git(dir, ['checkout', 'HEAD', '--', rel]);
  if (r.status !== 0) throw new Error(`git could not restore ${rel}: ${r.stderr.trim()}`);
}

module.exports = { isRepo, safeToWrite, isTracked, settingsState, restore };
