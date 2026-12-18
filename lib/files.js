// Pulling a server's user files (fileadmin and the like) into a checkout with
// rsync, one way only: nothing is written on the server, and nothing here is
// deleted, so a local file the server lacks stays.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { sh, sshArgs } = require('./remote');
const git = require('./git');

// Progress and --protect-args need rsync 3. macOS ships 2.6.9 or openrsync;
// Homebrew's lives in a folder lerd's own PATH may not have.
function rsyncUsable(versionText) {
  const m = String(versionText).match(/^rsync\s+version\s+v?(\d+)\./m);
  return !!m && Number(m[1]) >= 3 && !/openrsync/.test(versionText);
}

function findRsync() {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const bin = path.join(dir, 'rsync');
    if (!fs.existsSync(bin)) continue;
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (rsyncUsable(r.stdout || '')) return bin;
  }
  throw new Error('pulling files needs rsync 3 or newer on this machine; on macOS: brew install rsync');
}

// One round trip: whether the server has rsync, and which folders it has.
// "dir/" follows a symlinked folder, like Deployer's shared/ ones.
function checkCommand(env, folders) {
  const each = folders.map((f) => `if [ -d ${sh(f + '/')} ]; then echo "__HAS__ "${sh(f)}; else echo "__NO__ "${sh(f)}; fi`).join('; ');
  return `cd ${sh(env.path)} && { command -v rsync >/dev/null && echo __RSYNC__ || true; } && ${each || 'true'}`;
}

function checkRemote(env, folders) {
  const r = spawnSync('ssh', [...sshArgs(env), checkCommand(env, folders)], { encoding: 'utf8', maxBuffer: 1 << 20 });
  if (r.error) throw r.error;
  if (r.status === 255) throw new Error(`ssh to ${env.ssh} failed: ${r.stderr.trim() || 'no answer'}`);
  if (r.status !== 0) throw new Error(`${env.path} on ${env.ssh} is not reachable: ${r.stderr.trim() || 'cd failed'}`);
  const has = new Set();
  for (const m of r.stdout.matchAll(/^__HAS__ (.+)$/gm)) has.add(m[1]);
  return { rsync: /^__RSYNC__$/m.test(r.stdout), present: folders.filter((f) => has.has(f)), missing: folders.filter((f) => !has.has(f)) };
}

// Whether git keeps the pulled files out of commits: the folder must be
// ignored. Files committed inside it anyway, like fileadmin/.htaccess, are
// listed so the pull leaves them as they are.
function folderGitState(dir, folder) {
  if (!git.isRepo(dir)) return 'ok';
  if (!git.safeToWrite(dir, `${folder}/.lerd-typo3-probe`)) return 'not-ignored';
  return trackedIn(dir, folder).length ? 'tracked-inside' : 'ok';
}

// The committed files inside a folder, relative to it.
function trackedIn(dir, folder) {
  if (!git.isRepo(dir)) return [];
  const r = spawnSync('git', ['-C', dir, 'ls-files', '-z', '--', folder], { encoding: 'utf8', maxBuffer: 16 << 20 });
  return r.stdout.split('\0').filter(Boolean).map((f) => f.slice(folder.length + 1));
}

// rsync excludes that keep those files: anchored, with its wildcards escaped.
function keepRules(files) {
  return files.map((f) => '/' + f.replace(/[*?[\]\\]/g, '\\$&'));
}

// rsync's arguments for one folder. -a keeps times, so a second pull copies
// only what changed. No --delete. --safe-links drops symlinks pointing out of
// the folder. ssh's own compression stays off, as for the database: images and
// PDFs are packed already.
function rsyncArgs(env, folder, excludes, dest) {
  const ssh = ['ssh', ...sshArgs(env).slice(0, -2)].join(' ');
  return [
    '-a',
    '--protect-args',
    '--safe-links',
    '--no-inc-recursive',
    '--info=progress2',
    ...excludes.map((e) => `--exclude=${e}`),
    '-e',
    ssh,
    '--',
    `${env.ssh}:${env.path}/${folder}/`,
    dest.replace(/\/+$/, '') + '/',
  ];
}

// A progress2 line: "  12,345,678  42%  10.12MB/s  0:00:03 (xfr#5, to-chk=10/100)".
const PROGRESS = /^\s*([\d,.']+)\s+(\d+)%\s+(\S+\/s)\s+[\d:]+(?:\s+\(xfr#(\d+),\s+(?:ir|to)-chk=(\d+)\/(\d+)\))?/;

function parseProgress(line) {
  const m = PROGRESS.exec(line);
  if (!m) return null;
  const p = { bytes: Number(m[1].replace(/\D/g, '')), percent: Number(m[2]), rate: m[3], copied: m[4] ? Number(m[4]) : 0 };
  if (m[6]) {
    p.total = Number(m[6]);
    p.checked = p.total - Number(m[5]);
  }
  return p;
}

// Runs rsync for one folder, calling onProgress with each progress line.
// Resolves {code, last, log}; code 20 is rsync's own "stopped by a signal".
function transfer(bin, args, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const forget = require('./cancel').onCancel(() => child.kill('SIGTERM'));
    let log = '';
    let buf = '';
    let last = null;
    const keep = (s) => {
      log += s;
      if (log.length > 20000) log = log.slice(-20000);
    };
    child.stdout.on('data', (d) => {
      buf += d;
      const parts = buf.split(/[\r\n]/);
      buf = parts.pop();
      for (const line of parts) {
        const p = parseProgress(line);
        if (p) {
          last = p;
          if (onProgress) onProgress(p);
        } else if (line.trim()) keep(line + '\n');
      }
    });
    child.stderr.on('data', (d) => keep(String(d)));
    child.on('error', (e) => {
      forget();
      reject(e);
    });
    child.on('close', (code, signal) => {
      forget();
      resolve({ code: signal ? 20 : code, last, log: log.trim() });
    });
  });
}

module.exports = { rsyncUsable, findRsync, checkCommand, checkRemote, folderGitState, trackedIn, keepRules, rsyncArgs, parseProgress, transfer };
