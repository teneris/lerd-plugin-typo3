const test = require('node:test');
const assert = require('node:assert');
const { setEnvironment, removeEnvironment } = require('../lib/configedit');
const yaml = require('../lib/yaml');
const { normalize } = require('../lib/config');

const TEXT = `# servers
environments:
  development:
    ssh: a@dev
    path: /srv/dev   # current
    exclude_tables: [cache_*]

  staging:
    ssh: a@stage
    path: /srv/stage
default: development

# keys
env:
  A: "{{url}}"
`;

test('edits one environment and keeps comments, other keys and other environments', () => {
  const out = setEnvironment(TEXT, 'development', 'development', { ssh: 'b@dev', path: '/srv/dev2', port: '2222', php: '' }, true);
  assert.match(out, /# servers\nenvironments:\n  development:\n    ssh: b@dev\n    path: \/srv\/dev2\n    port: "2222"\n    exclude_tables: \[cache_\*\]\n\n  staging:/);
  assert.match(out, /# keys\nenv:\n  A: "\{\{url\}\}"\n$/);
  const c = normalize(yaml.parse(out));
  assert.equal(c.environments.development.port, '2222');
  assert.equal(c.default, 'development');
});

test('adds, renames, unsets default and removes', () => {
  let out = setEnvironment(TEXT, null, 'production', { ssh: 'a@prod', path: '/srv/prod' }, false);
  assert.deepEqual(Object.keys(normalize(yaml.parse(out)).environments), ['development', 'staging', 'production']);
  out = setEnvironment(out, 'development', 'dev', { ssh: 'a@dev', path: '/srv/dev' }, false);
  let c = normalize(yaml.parse(out));
  assert.ok(c.environments.dev && !c.environments.development);
  assert.equal(c.default, undefined);
  out = setEnvironment(out, 'staging', 'staging', { ssh: 'a@stage', path: '/srv/stage' }, true);
  out = removeEnvironment(out, 'staging');
  c = normalize(yaml.parse(out));
  assert.deepEqual(Object.keys(c.environments), ['dev', 'production']);
  assert.equal(c.default, undefined);
  assert.throws(() => setEnvironment(out, null, 'dev', { ssh: 'x@y', path: '/z' }), /already/);
  assert.throws(() => setEnvironment(out, null, 'a b', {}), /letters/);
});

test('starts a file from nothing', () => {
  const out = setEnvironment('', null, 'live', { ssh: 'a@b', path: '/x' }, true);
  assert.equal(out, 'environments:\n  live:\n    ssh: a@b\n    path: /x\ndefault: live\n');
});

test('edits the excluded tables, project-wide and per environment', () => {
  const { setExcludes } = require('../lib/configedit');
  let out = setExcludes(TEXT, ['cache_*', 'sys_log', 'tx_news_*']);
  let c = normalize(yaml.parse(out));
  assert.deepEqual(c.exclude_tables, ['cache_*', 'sys_log', 'tx_news_*']);
  out = setExcludes(out, ['cf_*']);
  assert.deepEqual(normalize(yaml.parse(out)).exclude_tables, ['cf_*']);
  assert.match(out, /# keys\nenv:/);
  out = setEnvironment(out, 'development', 'development', { ssh: 'a@dev', path: '/srv/dev', exclude_tables: ['only_*'] }, true);
  c = normalize(yaml.parse(out));
  assert.deepEqual(c.environments.development.exclude_tables, ['only_*']);
  assert.equal((out.match(/exclude_tables/g) || []).length, 2);
  out = setEnvironment(out, 'development', 'development', { ssh: 'a@dev', path: '/srv/dev', exclude_tables: null }, true);
  assert.equal(normalize(yaml.parse(out)).environments.development.exclude_tables, undefined);
  assert.deepEqual(normalize(yaml.parse(setExcludes('', []))).exclude_tables, []);
});
