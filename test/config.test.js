const test = require('node:test');
const assert = require('node:assert');
const yaml = require('../lib/yaml');
const { normalize, pickEnvironment, DEFAULT_EXCLUDES } = require('../lib/config');

const SAMPLE = `
# servers
environments:
  development:
    ssh: deploy@172.22.10.186
    path: /var/www/vhosts/test/deployment/current/   # trailing slash dropped
  staging:
    ssh: deploy@stage.example.com
    port: 2222
    path: /var/www/staging/current
    php: php8.4
default: development
exclude_tables: [cf_*, "cache_*", sys_log]
env:
  DATABASE_HOST: "{{db_host}}"
  DATABASE_NAME: '{{database}}'
  SWU_WORKTREE_URL: "{{url}}"
  IS_DDEV_PROJECT: true
worktree_env:
  SWB_WORKTREE_URL: "{{scheme}}://blaustein.{{domain}}/"
after_pull:
  - extension:setup
  - cache:flush --group=pages
`;

test('reads the sample config', () => {
  const c = normalize(yaml.parse(SAMPLE));
  assert.equal(c.environments.development.path, '/var/www/vhosts/test/deployment/current');
  assert.equal(c.environments.staging.port, '2222');
  assert.equal(c.environments.staging.php, 'php8.4');
  assert.equal(c.environments.development.php, 'php');
  assert.deepEqual(c.exclude_tables, ['cf_*', 'cache_*', 'sys_log']);
  assert.equal(c.env.IS_DDEV_PROJECT, 'true');
  assert.equal(c.env.DATABASE_NAME, '{{database}}');
  assert.deepEqual(c.after_pull, [['extension:setup'], ['cache:flush', '--group=pages']]);
  assert.equal(pickEnvironment(c).name, 'development');
  assert.equal(pickEnvironment(c, 'staging').name, 'staging');
  assert.throws(() => pickEnvironment(c, 'live'), /no environment live/);
});

test('defaults when keys are left out', () => {
  const c = normalize({ environments: { live: { ssh: 'a@b', path: '/x' } } });
  assert.deepEqual(c.exclude_tables, DEFAULT_EXCLUDES);
  assert.deepEqual(c.after_pull, [['database:updateschema'], ['extension:setup'], ['cache:flush']]);
  assert.equal(pickEnvironment(c).name, 'live');
  assert.equal(c.settings, 'config/system/settings.php');
});

test('refuses what could reach a shell or ssh option', () => {
  const env = (e) => () => normalize({ environments: { x: { ssh: 'a@b', path: '/p', ...e } } });
  assert.throws(env({ ssh: '-oProxyCommand=touch /tmp/x' }), /not user@host/);
  assert.throws(env({ ssh: 'a@b; rm -rf /' }), /not user@host/);
  assert.throws(env({ path: 'relative' }), /absolute/);
  assert.throws(env({ php: 'php; id' }), /command name/);
  assert.throws(env({ console: '../../bin/evil' }), /inside the project/);
  assert.throws(env({ port: '22; id' }), /not a port/);
  assert.throws(env({ shell: 'x' }), /not a setting/);
  assert.throws(() => normalize({ exclude_tables: ["cache_*' ; id"] }), /not a table name/);
  assert.throws(() => normalize({ after_pull: ['cache:flush; rm -rf /'] }), /plain arguments/);
  assert.throws(() => normalize({ env: { 'A-B': 'x' } }), /not an env variable/);
  assert.throws(() => normalize({ env: { A: 'x\ny' } }), /line break/);
  assert.throws(() => normalize({ settings: '../outside.php' }), /inside the project/);
  assert.throws(() => normalize({ default: 'nope' }), /not under environments/);
});

test('yaml subset refuses what it cannot read faithfully', () => {
  assert.throws(() => yaml.parse('a: &x 1'), /anchors/);
  assert.throws(() => yaml.parse('a:\n  <<: *b'), /anchors|merge/);
  assert.throws(() => yaml.parse('a: 1\na: 2'), /twice/);
  assert.deepEqual(yaml.parse('a:\n  - x # c\n  - "y # not a comment"\nb: []'), { a: ['x', 'y # not a comment'], b: [] });
});
