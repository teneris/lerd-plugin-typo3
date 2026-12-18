const test = require('node:test');
const assert = require('node:assert');
const r = require('../lib/remote');

const env = { name: 'dev', ssh: 'deploy@host', path: "/var/www/it's", php: 'php8.4', console: 'vendor/bin/typo3', port: '2222' };

test('ssh arguments end options before the host', () => {
  assert.deepEqual(r.sshArgs(env).slice(-4), ['-p', '2222', '--', 'deploy@host']);
});

test('console export quotes the path and every exclude', () => {
  const { command, input } = r.dumpCommand(env, 'console', null, ['cache_*', 'sys_log'], []);
  assert.equal(command, `cd '/var/www/it'\\''s' && 'php8.4' 'vendor/bin/typo3' database:export -e 'cache_*' -e 'sys_log'`);
  assert.equal(input, undefined);
});

test('mysqldump fallback keeps the password off the command line and dumps excluded tables empty', () => {
  const c = { driver: 'mysqli', host: 'db', port: 3306, user: 'u', password: 'p$w', dbname: 'typo3' };
  const { command, input } = r.dumpCommand(env, 'dump', c, ['cache_*'], ['cache_pages', 'cache_rootline']);
  assert.ok(!command.includes('p$w'));
  assert.equal(input, 'p$w\n');
  assert.match(command, /--ignore-table='typo3\.cache_pages' --ignore-table='typo3\.cache_rootline' 'typo3'/);
  assert.match(command, /--no-data .* 'typo3' 'cache_pages' 'cache_rootline'$/);
  assert.throws(() => r.dumpCommand(env, 'dump', { ...c, password: 'a\nb' }, [], []), /line break/);
});

test('wildcards match whole table names', () => {
  assert.deepEqual(r.matchTables(['cache_pages', 'cf_x', 'pages', 'sys_log', 'sys_logx', 'tt_content'], ['cache_*', 'cf_*', 'sys_log']), ['cache_pages', 'cf_x', 'sys_log']);
});

test('the PHP that reads the connection prints only the connection keys', () => {
  assert.match(r.READ_CONNECTION_PHP, /array_intersect_key/);
  assert.match(r.READ_CONNECTION_PHP, /getAdditionalConfigurationFileLocation/);
});

test('a packed dump reports a failing export instead of a short file', () => {
  assert.equal(r.packed('dump', 'none'), 'dump');
  assert.equal(r.packed('dump', 'gzip'), `{ dump || echo ${r.FAILED} >&2; } | gzip -1 -c`);
  assert.equal(r.pickCompressor('pigz'), 'pigz');
  assert.equal(r.pickCompressor('none'), 'none');
  assert.ok(['zstd', 'gzip'].includes(r.pickCompressor('zstd')));
});

test('streamTo unpacks on the way and fails on the marker', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-ssh-'));
  // An ssh that runs the remote command here.
  fs.writeFileSync(path.join(dir, 'ssh'), '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  try {
    const file = path.join(dir, 'out.sql');
    const env2 = { ssh: 'a@b', path: '/' };
    const sql = 'INSERT INTO pages VALUES (1);\n'.repeat(5000);
    fs.writeFileSync(path.join(dir, 'dump.sql'), sql);
    const got = await r.streamTo(env2, { command: r.packed(`cat '${dir}/dump.sql'`, 'gzip'), compressor: 'gzip' }, file);
    assert.equal(fs.readFileSync(file, 'utf8'), sql);
    assert.equal(got.written, sql.length);
    assert.ok(got.received < got.written / 10);
    await assert.rejects(r.streamTo(env2, { command: r.packed(`echo partial; echo 'Access denied' >&2; false`, 'gzip'), compressor: 'gzip' }, file), /dump on a@b failed: Access denied/);
    await assert.rejects(r.streamTo(env2, { command: `echo nope >&2; exit 3` }, file), /failed: nope/);
  } finally {
    process.env.PATH = oldPath;
  }
});
