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
