const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v = require('../lib/vite');

const WORKER = 'framework: typo3\nworkers:\n  - vite\ncustom_workers:\n  vite:\n    label: Vite\n    command: npm run dev\n    host: true\n    per_worktree: true\n';

test('finds a vite worker under custom_workers only', () => {
  assert.equal(v.hasWorker(WORKER), true);
  assert.equal(v.hasWorker('workers:\n  - vite\n'), false);
  assert.equal(v.hasWorker('custom_workers:\n  queue:\n    command: php artisan queue:work\n'), false);
  assert.equal(v.hasWorker(null), false);
});

test('a checkout is ready when worker, .env, context and the patched extension line up', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-vite-'));
  const site = { name: 'swu', path: dir, domain: 'swu.test', tls: true, worktrees: [] };
  const checkout = { site, path: dir, domain: 'swu.test', worktree: null, branch: '' };
  assert.equal(v.check(checkout), null, 'no vite_asset_collector, nothing to say');
  const svc = path.join(dir, 'vendor/praetorius/vite-asset-collector/Classes/Service');
  fs.mkdirSync(svc, { recursive: true });
  fs.writeFileSync(path.join(svc, 'ViteService.php'), "(string)$devServerUri->withPath('@vite/client'),");
  fs.writeFileSync(path.join(dir, '.env'), 'TYPO3_VITE_DEV_SERVER="auto"\n');
  let r = v.check(checkout);
  assert.equal(r.url, 'https://swu.test/@lerd-vite/');
  assert.equal(r.status, 'bad');
  assert.deepEqual(r.items.map((i) => i.status), ['bad', 'bad', 'warn', 'bad']);
  fs.writeFileSync(path.join(dir, '.lerd.yaml'), WORKER);
  fs.writeFileSync(path.join(dir, '.env'), 'TYPO3_VITE_DEV_SERVER=https://swu.test/@lerd-vite/\nTYPO3_CONTEXT=Development/Local\n');
  fs.writeFileSync(path.join(svc, 'ViteService.php'), "(string)$this->devServerPath($devServerUri, '@vite/client'),");
  r = v.check(checkout);
  assert.equal(r.status, 'ok', JSON.stringify(r.items));
});

test('the shipped patch targets the four places that drop the path', () => {
  const p = fs.readFileSync(path.join(__dirname, '../examples/patches/vite-asset-collector-devserver-base-path.patch'), 'utf8');
  assert.equal((p.match(/^-.*withPath\(/gm) || []).length, 4);
  assert.match(p, /rtrim\(\$devServerUri->getPath\(\), '\/'\)/);
});

test('vite: true puts the dev server on vite.<domain>, with a placeholder for .env', () => {
  const { normalize } = require('../lib/config');
  const co = require('../lib/checkout');
  assert.deepEqual(normalize({ vite: true }).vite, { subdomain: 'vite' });
  assert.deepEqual(normalize({ vite: { subdomain: 'assets' } }).vite, { subdomain: 'assets' });
  assert.equal(normalize({}).vite, null);
  assert.throws(() => normalize({ vite: { subdomain: 'a.b' } }), /one DNS label/);
  const site = { name: 'swu', path: '/x', domain: 'swu.test', tls: true };
  assert.equal(co.placeholders({ site, domain: 'feat.swu.test' }, 'db', {}, '', { subdomain: 'vite' }).vite_url, 'https://vite.feat.swu.test/');
});

test('the nginx block goes in once, between its markers, keeping the rest', () => {
  const n = require('../lib/nginx');
  const b = n.block();
  assert.match(b, /if \(\$host ~ \^vite\\\.\) \{\n    rewrite \^\/\(\?!@lerd-vite\/\)\(\.\*\)\$ \/@lerd-vite\/\$1 last;\n\}/);
  const mine = 'client_max_body_size 200m;\n';
  const once = n.merge(mine, b);
  assert.ok(once.startsWith(mine));
  assert.equal(n.merge(once, b), once);
  const changed = n.merge(once, n.block('assets'));
  assert.equal(changed.split(n.START).length, 2);
  assert.match(changed, /\^assets\\\./);
  assert.equal(n.merge('', b), b + '\n');
});

test('the nginx editor lerd opens merges into the file it is given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-ngx-'));
  const file = path.join(dir, 'o.conf');
  fs.writeFileSync(file, '# mine\n');
  const n = require('../lib/nginx');
  const r = require('node:child_process').spawnSync(path.join(__dirname, '../bin/nginx-editor'), [file], { env: { ...process.env, LERD_TYPO3_NGINX_BLOCK: n.block() } });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(fs.readFileSync(file, 'utf8'), '# mine\n\n' + n.block() + '\n');
});

test('TYPO3 up to 12 gets the backend block, unless the user wrote a /typo3/ location', () => {
  const n = require('../lib/nginx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-be-'));
  const checkout = { path: dir };
  assert.equal(n.needsBackend(dir), false);
  assert.deepEqual(n.wantedFor(checkout, '', { subdomain: 'vite' }), [n.cspBlock(), n.block('vite')]);
  fs.mkdirSync(path.join(dir, 'public', 'typo3'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'public', 'typo3', 'index.php'), '<?php');
  assert.equal(n.needsBackend(dir), true);
  assert.deepEqual(n.wantedFor(checkout, '', null), [n.backendBlock(), n.cspBlock()]);
  // Already merged: still wanted (ensure skips it as present), never doubled.
  const both = n.mergeAll('', [n.backendBlock(), n.block()]);
  assert.equal(n.ownBackend(both), false);
  assert.equal(n.mergeAll(both, [n.backendBlock(), n.block()]), both);
  // The user's own rule wins.
  assert.equal(n.ownBackend('location /typo3/ {\n try_files $uri /typo3/index.php;\n}\n'), true);
  assert.deepEqual(n.wantedFor(checkout, 'location /typo3/ { }', null), [n.cspBlock()]);
  // A custom web-dir from composer.json.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-be-'));
  fs.writeFileSync(path.join(other, 'composer.json'), JSON.stringify({ extra: { 'typo3/cms': { 'web-dir': 'web' } } }));
  fs.mkdirSync(path.join(other, 'web', 'typo3'), { recursive: true });
  fs.writeFileSync(path.join(other, 'web', 'typo3', 'index.php'), '<?php');
  assert.equal(n.needsBackend(other), true);
});

test('the nginx editor takes several blocks at once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-ngx-'));
  const file = path.join(dir, 'o.conf');
  fs.writeFileSync(file, '');
  const n = require('../lib/nginx');
  const blocks = [n.backendBlock(), n.block()];
  const r = require('node:child_process').spawnSync(path.join(__dirname, '../bin/nginx-editor'), [file], { env: { ...process.env, LERD_TYPO3_NGINX_BLOCKS: JSON.stringify(blocks) } });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(fs.readFileSync(file, 'utf8'), n.backendBlock() + '\n\n' + n.block() + '\n');
});
