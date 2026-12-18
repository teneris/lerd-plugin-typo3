const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const s = require('../lib/sites');
const co = require('../lib/checkout');

const SWU = `base: 'https://www.swu.de/'
baseVariants:
  -
    base: '%env(SWU_WORKTREE_URL)%'
    condition: 'getenv("IS_DDEV_PROJECT") == "true" and getenv("SWU_WORKTREE_URL")'
  - base: 'https://facelift.swu.de/'
    condition: 'applicationContext == "Production/Facelift"'
languages:
  -
    base: /
`;

test('reads base and baseVariants, not the languages', () => {
  const c = s.parseSiteConfig(SWU);
  assert.equal(c.base, 'https://www.swu.de/');
  assert.deepEqual(c.variants.map((v) => v.base), ['%env(SWU_WORKTREE_URL)%', 'https://facelift.swu.de/']);
});

test('conditions', () => {
  const ctx = { env: { A: 'true', B: '' }, applicationContext: 'Development/Local' };
  assert.equal(s.evaluate('getenv("A") == "true" and getenv("B")', ctx), false);
  assert.equal(s.evaluate('getenv("A") == "true" && !getenv("B")', ctx), true);
  assert.equal(s.evaluate("applicationContext == 'Development/Local' or getenv('X')", ctx), true);
  assert.equal(s.evaluate('(getenv("X") || getenv("A")) and applicationContext != "Production"', ctx), true);
  assert.throws(() => s.evaluate('request.getHost() == "x"', ctx), s.Unknown);
});

test('each checkout gets its own domain, and a wrong one is named', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-sites-'));
  for (const d of ['main', 'wt']) {
    fs.mkdirSync(path.join(dir, d, 'config/sites/swu'), { recursive: true });
    fs.writeFileSync(path.join(dir, d, 'config/sites/swu/config.yaml'), SWU);
  }
  const site = { name: 'swu', path: path.join(dir, 'main'), domain: 'swu.test', domains: ['swu.test', 'other.test'], worktrees: [{ branch: 'feat', path: path.join(dir, 'wt'), domain: 'feat.swu.test' }] };
  const [main, wt] = co.checkoutsOf(site);
  const all = [main, wt];
  fs.writeFileSync(path.join(dir, 'main/.env'), 'IS_DDEV_PROJECT=true\nSWU_WORKTREE_URL=https://swu.test/\n');
  fs.writeFileSync(path.join(dir, 'wt/.env'), 'IS_DDEV_PROJECT=true\nSWU_WORKTREE_URL=https://swu.test/\n');
  assert.equal(s.check(main, all)[0].status, 'ok');
  const copied = s.check(wt, all)[0];
  assert.equal(copied.status, 'warn');
  assert.match(copied.note, /swu\.test/);
  assert.equal(s.check(wt, all, { SWU_WORKTREE_URL: 'https://feat.swu.test/' })[0].status, 'ok');
  const live = s.check(main, all, { IS_DDEV_PROJECT: 'false' })[0];
  assert.equal(live.url, 'https://www.swu.de/');
  assert.equal(live.status, 'bad');
  assert.deepEqual([...s.envKeysUsed(path.join(dir, 'main'))].sort(), ['IS_DDEV_PROJECT', 'SWU_WORKTREE_URL']);
});
