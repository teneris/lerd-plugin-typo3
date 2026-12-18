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

test('checks and fixes a container-runtime checkout', { skip: !fs.existsSync('/usr/bin/php') && 'needs php' }, async () => {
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
    let c = byId(await doctor.checks(checkout, null));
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
    const done = await doctor.fix(checkout, null, {}, () => {});
    assert.equal(done.length, 3);
    assert.equal(fs.readFileSync(f.ini, 'utf8'), 'memory_limit = 512M\nmax_input_vars = 1500\nmax_execution_time = 240\n');
    assert.match(fs.readFileSync(f.ngx, 'utf8'), /location \/typo3\//);
    assert.match(fs.readFileSync(f.ngx, 'utf8'), /location \/fileadmin\/ \{/);
    c = byId(await doctor.checks(checkout, null));
    for (const id of ['memory_limit', 'max_execution_time', 'max_input_vars', 'backend', 'csp']) assert.equal(c[id].status, 'ok', id);
    fs.writeFileSync(path.join(co, 'config/system/additional.php'), "<?php ['processor_path' => '/usr/bin/'];");
    c = byId(await doctor.checks(checkout, null));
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

test('solr in .lerd/typo3.yaml: cores map to schemas, nothing else', () => {
  const { normalize } = require('../lib/config');
  const c = normalize({ solr: { cores: { core_de: 'german/schema.xml', core_swb_de: 'german/schema.xml' } } });
  assert.deepEqual(c.solr, { service: undefined, configset: undefined, cores: { core_de: 'german/schema.xml', core_swb_de: 'german/schema.xml' } });
  assert.equal(normalize({}).solr, null);
  assert.throws(() => normalize({ solr: { cores: { core_de: '../x.xml' } } }), /schema inside the configset/);
  assert.throws(() => normalize({ solr: { cores: ['core_de'] } }), /must map core names/);
  assert.throws(() => normalize({ solr: { cores: {}, port: 1 } }), /solr\.port is not a setting/);
});

test('Solr is reached by name in lerd, on its published port with native PHP', () => {
  const solr = require('../lib/solr');
  const services = [{ name: 'solr', port: 8984 }];
  assert.deepEqual(solr.connection('solr', services, 'container'), { host: 'lerd-solr', port: '8983', hostPort: '8984' });
  assert.deepEqual(solr.connection('solr', services, 'native'), { host: '127.0.0.1', port: '8984', hostPort: '8984' });
  assert.equal(solr.serviceOf({ services: ['mailpit', 'mariadb-11-8', 'solr'] }, null), 'solr');
  assert.equal(solr.serviceOf({ services: ['solr-10'] }, null), 'solr-10');
  assert.equal(solr.serviceOf({ services: [] }, { solr: { service: 'search' } }), 'search');
  const co = require('../lib/checkout');
  const site = { name: 's', path: '/x', domain: 's.test', tls: true };
  const v = co.placeholders({ site, domain: 's.test' }, 'db', {}, '', null, solr.connection('solr', services, 'native'));
  assert.equal(v.solr_host, '127.0.0.1');
  assert.equal(v.solr_port, '8984');
});

test('typo3:solr copies EXT:solr into Solr home once and creates missing cores', async () => {
  const http = require('node:http');
  const solr = require('../lib/solr');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-solr-'));
  const site = path.join(dir, 'site');
  const ext = path.join(site, solr.EXT);
  fs.mkdirSync(path.join(ext, 'configsets/ext_solr_12_1_0/conf/german'), { recursive: true });
  fs.writeFileSync(path.join(ext, 'configsets/ext_solr_12_1_0/conf/solrconfig.xml'), '<config/>');
  fs.writeFileSync(path.join(ext, 'configsets/ext_solr_12_1_0/conf/german/schema.xml'), '<schema/>');
  fs.mkdirSync(path.join(ext, 'typo3lib'));
  fs.writeFileSync(path.join(ext, 'typo3lib/solr-typo3-plugin.jar'), 'jar');
  fs.writeFileSync(path.join(ext, 'solr.xml'), '<solr><str name="sharedLib">typo3lib/</str></solr>');
  const data = path.join(dir, 'lerd');
  const home = path.join(data, 'data/solr/data');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'solr.xml'), '<solr/>');
  const log = path.join(dir, 'lerd.log');
  const lerd = path.join(dir, 'fake-lerd');
  fs.writeFileSync(lerd, `#!/bin/sh\necho "$*" >> '${log}'\n`);
  fs.chmodSync(lerd, 0o755);
  const have = { core_de: { name: 'core_de' } };
  const asked = [];
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    asked.push(q.get('action'));
    if (q.get('action') === 'CREATE') have[q.get('name')] = { name: q.get('name'), configSet: q.get('configSet'), schema: q.get('schema') };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: have }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = { LERD_PLUGIN_DIR: process.env.LERD_PLUGIN_DIR, LERD_BIN: process.env.LERD_BIN };
  process.env.LERD_PLUGIN_DIR = path.join(data, 'plugins', 'typo3');
  process.env.LERD_BIN = lerd;
  try {
    const checkout = { path: site, site: { name: 's', path: site, services: ['solr'] } };
    const config = { solr: { cores: { core_de: 'german/schema.xml', core_swb_de: 'german/schema.xml' } } };
    const ctx = { services: [{ name: 'solr', port: server.address().port }], runtime: 'native' };
    const lines = [];
    assert.deepEqual(await solr.setup(checkout, config, ctx, (l) => lines.push(l)), ['core_swb_de']);
    assert.equal(fs.readFileSync(path.join(home, 'typo3lib/solr-typo3-plugin.jar'), 'utf8'), 'jar');
    assert.match(fs.readFileSync(path.join(home, 'solr.xml'), 'utf8'), /typo3lib/);
    assert.equal(fs.readFileSync(path.join(home, 'solr.xml.lerd-typo3.bak'), 'utf8'), '<solr/>');
    assert.ok(fs.existsSync(path.join(home, 'configsets/ext_solr_12_1_0/conf/german/schema.xml')));
    assert.deepEqual(have.core_swb_de, { name: 'core_swb_de', configSet: 'ext_solr_12_1_0', schema: 'german/schema.xml' });
    assert.equal(fs.readFileSync(log, 'utf8'), 'service restart solr\n');
    assert.match(lines.join('\n'), /core core_de is there already/);
    // A second run changes nothing and restarts nothing.
    assert.deepEqual(await solr.setup(checkout, config, ctx, () => {}), []);
    assert.equal(fs.readFileSync(log, 'utf8'), 'service restart solr\n');
    const c = await solr.check(checkout, config, ctx);
    assert.deepEqual(c.missing, []);
  } finally {
    server.close();
    Object.assign(process.env, env);
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  }
});
