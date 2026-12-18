const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const doctor = require('../lib/doctor');

test('memory sizes compare like PHP reads them', () => {
  assert.equal(doctor.bytes('128M'), 128 * 1024 * 1024);
  assert.equal(doctor.bytes('1G') > doctor.bytes('512M'), true);
  assert.equal(doctor.bytes('-1'), Infinity);
  assert.equal(doctor.bytes('nonsense'), null);
});

test('bare gs in delegates.xml gets the full path, whichever quotes it uses', () => {
  const xml = [
    '<delegate decode="ps:alpha" stealth="True" command="&quot;gs&quot; -sstdout=%%stderr -dQUIET"/>',
    '<delegate decode="eps" command="&apos;gs&apos; -q"/>',
    '<delegate decode="pdf" command="&quot;/opt/homebrew/bin/gs&quot; -q"/>',
    '<delegate decode="gsx" command="&quot;gsx&quot;"/>',
  ].join('\n');
  assert.equal(doctor.bareGs(xml), 2);
  const pinned = doctor.pinGs(xml, '/opt/homebrew/bin/gs');
  assert.equal(doctor.bareGs(pinned), 0);
  assert.match(pinned, /command="&quot;\/opt\/homebrew\/bin\/gs&quot; -sstdout/);
  assert.match(pinned, /command="&apos;\/opt\/homebrew\/bin\/gs&apos; -q"/);
  assert.match(pinned, /&quot;gsx&quot;/);
  assert.equal(doctor.pinGs(pinned, '/opt/homebrew/bin/gs'), pinned);
});

test('php.ini gets one key set, the rest kept', () => {
  assert.equal(doctor.iniSet('', 'memory_limit', '512M'), 'memory_limit = 512M\n');
  assert.equal(doctor.iniSet('; mine\nupload_max_filesize = 64M', 'memory_limit', '512M'), '; mine\nupload_max_filesize = 64M\nmemory_limit = 512M\n');
  assert.equal(doctor.iniSet('memory_limit=128M\nx = 1\n', 'memory_limit', '512M'), 'memory_limit = 512M\nx = 1\n');
  assert.equal(doctor.iniSet(';memory_limit = 1G\n', 'memory_limit', '512M'), ';memory_limit = 1G\nmemory_limit = 512M\n');
});

test('processor_path comes from additional.php over settings.php, through .env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-gfx-'));
  fs.mkdirSync(path.join(dir, 'config/system'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config/system/settings.php'), "<?php return ['GFX' => ['processor' => 'GraphicsMagick', 'processor_path' => '/usr/bin/']];");
  assert.deepEqual(doctor.gfxConfig(dir), { processor: 'GraphicsMagick', path: '/usr/bin/', from: 'config/system/settings.php', envKey: null });
  fs.writeFileSync(path.join(dir, 'config/system/additional.php'), "<?php 'GFX' => ['processor' => 'ImageMagick', 'processor_path' => getenv('TYPO3_GFX_PROCESSOR_PATH') ?: '/usr/bin/'];");
  let g = doctor.gfxConfig(dir);
  assert.equal(g.processor, 'ImageMagick');
  assert.equal(g.path, '/usr/bin/');
  assert.equal(g.envKey, 'TYPO3_GFX_PROCESSOR_PATH');
  assert.match(g.from, /not set in \.env/);
  fs.writeFileSync(path.join(dir, '.env'), 'TYPO3_GFX_PROCESSOR_PATH="/opt/homebrew/bin/"\n');
  g = doctor.gfxConfig(dir);
  assert.equal(g.path, '/opt/homebrew/bin/');
  assert.match(g.from, /via TYPO3_GFX_PROCESSOR_PATH in \.env/);
});

test('the ini editor lerd opens sets the key in the file it is given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-ini-'));
  const file = path.join(dir, '95-shared.ini');
  fs.writeFileSync(file, 'display_errors = On\n');
  execFileSync(path.join(__dirname, '../bin/ini-editor'), [file], { env: { ...process.env, LERD_TYPO3_INI_SET: 'memory_limit=512M' } });
  assert.equal(fs.readFileSync(file, 'utf8'), 'display_errors = On\nmemory_limit = 512M\n');
  execFileSync(path.join(__dirname, '../bin/ini-editor'), [file], { env: { ...process.env, LERD_TYPO3_INI_SET: JSON.stringify({ memory_limit: '1G', max_input_vars: '1500' }) } });
  assert.equal(fs.readFileSync(file, 'utf8'), 'display_errors = On\nmemory_limit = 1G\nmax_input_vars = 1500\n');
});

// A checkout on a fake lerd whose `php` is this machine's PHP, on the
// container runtime (not macOS), with TYPO3 12's backend entry point.
function fakeLerd(dir, { memory = '128M', nginxText = '' } = {}) {
  const bin = path.join(dir, 'lerd');
  const ngx = path.join(dir, 'override.conf');
  const ini = path.join(dir, 'shared.ini');
  fs.writeFileSync(ngx, nginxText);
  fs.writeFileSync(ini, `memory_limit = ${memory}\nmax_input_vars = 1000\n`);
  fs.writeFileSync(bin, `#!/bin/sh
case "$1" in
  php) shift; exec php -n -c '${ini}' "$@";;
  nginx) if [ "$2" = show ]; then cat '${ngx}'; else "$EDITOR" '${ngx}'; fi;;
  php:ini) "$EDITOR" '${ini}';;
  *) exit 1;;
esac
`);
  fs.chmodSync(bin, 0o755);
  return { bin, ngx, ini };
}

test('checks and fixes a container-runtime checkout', { skip: !fs.existsSync('/usr/bin/php') && 'needs php' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-doc-'));
  const co = path.join(dir, 'site');
  fs.mkdirSync(path.join(co, 'public/typo3'), { recursive: true });
  fs.mkdirSync(path.join(co, 'config/system'), { recursive: true });
  fs.writeFileSync(path.join(co, 'public/typo3/index.php'), '<?php');
  fs.writeFileSync(path.join(co, 'config/system/additional.php'), "<?php ['processor_path' => '/nowhere/'];");
  const f = fakeLerd(dir);
  const old = process.env.LERD_BIN;
  process.env.LERD_BIN = f.bin;
  try {
    const checkout = { path: co, site: { name: 'site', path: co }, branch: '' };
    const byId = (items) => Object.fromEntries(items.map((i) => [i.id, i]));
    let c = byId(doctor.checks(checkout, null));
    assert.equal(c.runtime.status, 'ok');
    assert.equal(c.memory_limit.status, 'bad');
    assert.equal(c.max_execution_time.status, 'bad');
    assert.match(c.max_execution_time.note, /^30;/);
    assert.equal(c.max_input_vars.status, 'bad');
    assert.equal(c.csp.status, 'bad');
    assert.equal(c.processor_path.status, 'bad');
    assert.match(c.processor_path.note, /has no convert/);
    assert.match(c.processor_path.note, /getenv\('TYPO3_GFX_PROCESSOR_PATH'\)/);
    assert.equal(c.backend.status, 'bad');
    const done = doctor.fix(checkout, null, () => {});
    assert.equal(done.length, 3);
    assert.equal(fs.readFileSync(f.ini, 'utf8'), 'memory_limit = 512M\nmax_input_vars = 1500\nmax_execution_time = 240\n');
    assert.match(fs.readFileSync(f.ngx, 'utf8'), /location \/typo3\//);
    assert.match(fs.readFileSync(f.ngx, 'utf8'), /location \/fileadmin\/ \{/);
    c = byId(doctor.checks(checkout, null));
    for (const id of ['memory_limit', 'max_execution_time', 'max_input_vars', 'backend', 'csp']) assert.equal(c[id].status, 'ok', id);
    fs.writeFileSync(path.join(co, 'config/system/additional.php'), "<?php ['processor_path' => '/usr/bin/'];");
    c = byId(doctor.checks(checkout, null));
    assert.equal(c.processor_path.status, fs.existsSync('/usr/bin/convert') ? 'ok' : 'bad');
  } finally {
    process.env.LERD_BIN = old;
  }
});

test('a CSP the user set keeps the plugin one out', () => {
  const n = require('../lib/nginx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-csp-'));
  const checkout = { path: dir };
  assert.deepEqual(n.wantedFor(checkout, '', null), [n.cspBlock()]);
  assert.deepEqual(n.wantedFor(checkout, n.cspBlock(), null), [n.cspBlock()]);
  assert.equal(n.ownCsp(n.cspBlock()), false);
  assert.deepEqual(n.wantedFor(checkout, 'location /fileadmin/ { add_header Content-Security-Policy "x"; }', null), []);
});
