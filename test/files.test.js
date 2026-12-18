const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const f = require('../lib/files');
const { normalize } = require('../lib/config');
const { setFiles } = require('../lib/configedit');

const env = { name: 'dev', ssh: 'deploy@host', path: '/var/www/site/current', port: '2222' };

test('config: files default to fileadmin without processed images', () => {
  const c = normalize({ environments: { dev: { ssh: 'a@b', path: '/x' } } });
  assert.deepEqual(c.files, ['public/fileadmin']);
  assert.deepEqual(c.exclude_files, ['_processed_/', '_temp_/']);
  const d = normalize({ files: ['public/fileadmin/', 'public/uploads'], exclude_files: ['*.zip'], environments: { dev: { ssh: 'a@b', path: '/x', files: ['public/fileadmin'], exclude_files: [] } } });
  assert.deepEqual(d.files, ['public/fileadmin', 'public/uploads']);
  assert.deepEqual(d.environments.dev.exclude_files, []);
});

test('config: files never reach code, config or outside the project', () => {
  for (const bad of ['.', '..', '../x', '/etc', 'public/../config', 'config/sites', 'vendor', 'public', '.git', 'public/typo3conf', '-rf', '']) {
    assert.throws(() => normalize({ files: [bad] }), /files/, bad);
  }
  assert.throws(() => normalize({ files: ['public/fileadmin', 'public/fileadmin/user_upload'] }), /inside/);
  assert.throws(() => normalize({ exclude_files: ['--delete'] }), /pattern/);
  assert.throws(() => normalize({ exclude_files: ['../x'] }), /pattern/);
});

test('rsync 3 is wanted, not macOS 2.6.9 or openrsync', () => {
  assert.equal(f.rsyncUsable('rsync  version 3.4.1  protocol version 32'), true);
  assert.equal(f.rsyncUsable('rsync  version 2.6.9  protocol version 29'), false);
  assert.equal(f.rsyncUsable('openrsync: protocol version 29\nrsync version 2.6.9 compatible'), false);
});

test('rsync arguments pull one way and never delete', () => {
  const args = f.rsyncArgs(env, 'public/fileadmin', ['_processed_/'], '/home/me/site/public/fileadmin/');
  assert.ok(!args.some((a) => a.startsWith('--delete')));
  assert.ok(args.includes('--protect-args') && args.includes('--safe-links'));
  assert.ok(args.includes('--exclude=_processed_/'));
  assert.deepEqual(args.slice(-2), ['deploy@host:/var/www/site/current/public/fileadmin/', '/home/me/site/public/fileadmin/']);
  assert.equal(args[args.indexOf('-e') + 1], 'ssh -o BatchMode=yes -o ConnectTimeout=15 -o Compression=no -p 2222');
});

test('progress lines are read', () => {
  assert.deepEqual(f.parseProgress('     12,345,678  42%   10.12MB/s    0:00:03 (xfr#5, to-chk=10/100)'), { bytes: 12345678, percent: 42, rate: '10.12MB/s', copied: 5, total: 100, checked: 90 });
  assert.deepEqual(f.parseProgress('          32,768   0%    0.00kB/s    0:00:00'), { bytes: 32768, percent: 0, rate: '0.00kB/s', copied: 0 });
  assert.equal(f.parseProgress('sent 1,234 bytes'), null);
});

test('committed files are kept with anchored, escaped rules', () => {
  assert.deepEqual(f.keepRules(['.htaccess', 'a/b[1]*.txt']), ['/.htaccess', '/a/b\\[1\\]\\*.txt']);
});

test('the server check quotes folders', () => {
  assert.match(f.checkCommand(env, ["it's"]), /\[ -d 'it'\\''s\/' \]/);
});

test('setFiles writes both lists, keeping the rest', () => {
  const text = 'environments:\n  dev:\n    ssh: a@b\n    path: /x\n\n# tables\nexclude_tables:\n  - cache_*\n\nafter_pull: []\n';
  const out = setFiles(text, ['public/fileadmin'], ['_processed_/', '*.zip']);
  assert.match(out, /exclude_tables:\n  - cache_\*\n\nfiles:\n  - public\/fileadmin\n\nexclude_files:\n  - _processed_\/\n  - "\*\.zip"\n\nafter_pull: \[\]/);
  assert.equal(setFiles(out, ['public/uploads'], []).match(/^files:/gm).length, 1);
  assert.deepEqual(normalize(require('../lib/yaml').parse(setFiles(out, ['public/uploads'], []))).exclude_files, []);
});

test('a real rsync through a stand-in ssh copies, follows a symlinked folder and leaves local files', { skip: spawnSync('rsync', ['--version']).status !== 0 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-files-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // Drops ssh's options and the host, then runs the command here.
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o|-p|-l) shift 2;; --) shift; break;; -*) shift;; *) break;; esac; done\nshift\nexec sh -c "$*"\n', { mode: 0o755 });
  const server = path.join(dir, 'server');
  fs.mkdirSync(path.join(server, 'shared/fileadmin/_processed_/a'), { recursive: true });
  fs.mkdirSync(path.join(server, 'current/public'), { recursive: true });
  fs.symlinkSync(path.join(server, 'shared/fileadmin'), path.join(server, 'current/public/fileadmin'));
  fs.writeFileSync(path.join(server, 'shared/fileadmin/a.jpg'), 'img');
  fs.writeFileSync(path.join(server, 'shared/fileadmin/_processed_/a/b.jpg'), 'processed');
  fs.writeFileSync(path.join(server, 'shared/fileadmin/.htaccess'), 'server');
  const project = path.join(dir, 'local');
  const local = path.join(project, 'public/fileadmin');
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, 'mine.txt'), 'local');
  // A project that commits fileadmin/.htaccess and ignores the rest, like many do.
  fs.writeFileSync(path.join(local, '.htaccess'), 'committed');
  fs.writeFileSync(path.join(project, '.gitignore'), '/public/fileadmin/*\n!/public/fileadmin/.htaccess\n');
  const g = (...a) => spawnSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  g('init', '-q');
  g('add', '.');
  g('commit', '-qm', 'x');
  assert.equal(f.folderGitState(project, 'public/fileadmin'), 'tracked-inside');
  assert.deepEqual(f.trackedIn(project, 'public/fileadmin'), ['.htaccess']);
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const e = { ssh: 'a@b', path: path.join(server, 'current') };
    const remote = f.checkRemote(e, ['public/fileadmin', 'public/uploads']);
    assert.deepEqual(remote, { rsync: true, present: ['public/fileadmin'], missing: ['public/uploads'] });
    const seen = [];
    const r = await f.transfer(f.findRsync(), f.rsyncArgs(e, 'public/fileadmin', ['_processed_/', ...f.keepRules(f.trackedIn(project, 'public/fileadmin'))], local), (p) => seen.push(p));
    assert.equal(r.code, 0, r.log);
    assert.equal(fs.readFileSync(path.join(local, 'a.jpg'), 'utf8'), 'img');
    assert.ok(fs.existsSync(path.join(local, 'mine.txt')));
    assert.equal(fs.readFileSync(path.join(local, '.htaccess'), 'utf8'), 'committed');
    assert.ok(!fs.existsSync(path.join(local, '_processed_')));
    assert.equal(r.last.copied, 1);
  } finally {
    process.env.PATH = oldPath;
  }
});
