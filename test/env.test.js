const test = require('node:test');
const assert = require('node:assert');
const dotenv = require('../lib/dotenv');
const co = require('../lib/checkout');
const { normalize } = require('../lib/config');

test('dotenv keeps lines and order, changes values in place, appends new keys', () => {
  const before = '# TYPO3\nDATABASE_HOST="db"\nexport DATABASE_PORT=3306\nOTHER=keep # note\n';
  const { text, changed } = dotenv.apply(before, { DATABASE_HOST: '127.0.0.1', DATABASE_PORT: '3306', NEW_URL: 'https://a.test/' });
  assert.deepEqual(changed, ['DATABASE_HOST', 'NEW_URL']);
  assert.equal(text, '# TYPO3\nDATABASE_HOST=127.0.0.1\nexport DATABASE_PORT=3306\nOTHER=keep # note\n\n# lerd typo3 plugin\nNEW_URL=https://a.test/\n');
  const again = dotenv.apply(text, { NEW_URL: 'https://b.test/' });
  assert.equal(again.text.match(/# lerd typo3 plugin/g).length, 1);
  assert.deepEqual(dotenv.read(again.text).NEW_URL, 'https://b.test/');
  assert.equal(dotenv.quote('a b"$c'), '"a b\\"\\$c"');
});

const site = {
  name: 'swu',
  path: '/code/swu',
  domain: 'swu-facelift.test',
  tls: true,
  services: ['mailpit', 'mariadb-11-8', 'solr'],
  databases: [{ service: 'mariadb-11-8', database: 'swu' }],
  db_database: 'swu',
  worktrees: [
    { branch: 'feature-x', git_branch: 'feature/x', domain: 'feature-x.swu-facelift.test', path: '/code/swu/swu-feature-x' },
    { branch: 'iso', domain: 'iso.swu-facelift.test', path: '/code/swu-iso', db_isolated: true, db_database: 'swu_iso' },
  ],
};
const config = normalize({
  env: {
    DATABASE_HOST: '{{db_host}}',
    DATABASE_PORT: '{{db_port}}',
    DATABASE_NAME: '{{database}}',
    SWU_WORKTREE_URL: '{{url}}',
    SWB_WORKTREE_URL: '{{scheme}}://swu-blaustein.test/',
  },
  worktree_env: { SWB_WORKTREE_URL: '{{scheme}}://blaustein.{{domain}}/' },
});
const services = [{ name: 'mariadb-11-8', port: 3307 }];

function valuesFor(checkout, runtime) {
  const service = co.databaseService(site);
  const db = co.databaseName(checkout, config);
  return co.envValues(checkout, config, co.placeholders(checkout, db, co.connection(service, services, runtime, config.database), service));
}

test('main checkout gets the site URL and the native connection', () => {
  const [main] = co.checkoutsOf(site);
  assert.deepEqual(valuesFor(main, 'native'), {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '3307',
    DATABASE_NAME: 'swu',
    SWU_WORKTREE_URL: 'https://swu-facelift.test/',
    SWB_WORKTREE_URL: 'https://swu-blaustein.test/',
  });
});

test('a worktree gets its own domain, and its own database when isolated', () => {
  const [, wt, iso] = co.checkoutsOf(site);
  const v = valuesFor(wt, 'container');
  assert.equal(v.SWU_WORKTREE_URL, 'https://feature-x.swu-facelift.test/');
  assert.equal(v.SWB_WORKTREE_URL, 'https://blaustein.feature-x.swu-facelift.test/');
  assert.equal(v.DATABASE_HOST, 'lerd-mariadb-11-8');
  assert.equal(v.DATABASE_PORT, '3306');
  assert.equal(v.DATABASE_NAME, 'swu');
  assert.equal(valuesFor(iso, 'native').DATABASE_NAME, 'swu_iso');
});

test('the checkout is found by folder, deepest first, by branch or by worktree name', () => {
  assert.equal(co.resolveCheckout([site], { cwd: '/code/swu/swu-feature-x/public' }).branch, 'feature-x');
  assert.equal(co.resolveCheckout([site], { cwd: '/code/swu/public' }).branch, '');
  assert.equal(co.resolveCheckout([site], { siteName: 'swu', branch: 'feature/x' }).branch, 'feature-x');
  assert.equal(co.findWorktree(site, 'swu-iso').branch, 'iso');
  assert.throws(() => co.resolveCheckout([site], { cwd: '/elsewhere' }), /linked TYPO3 project/);
});

test('an unknown placeholder is an error, not an empty value', () => {
  assert.throws(() => co.render('{{home}}', { url: 'x' }, 'env.A'), /\{\{home\}\} is not a placeholder/);
});
