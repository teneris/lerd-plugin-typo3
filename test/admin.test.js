const test = require('node:test');
const assert = require('node:assert');
const { normalize } = require('../lib/config');

test('admin and the default after_pull', () => {
  const c = normalize({ admin: { username: 'jens' } });
  assert.deepEqual(c.admin, { username: 'jens', password: undefined });
  assert.deepEqual(c.after_pull.map((a) => a[0]), ['database:updateschema', 'extension:setup', 'cache:flush']);
  assert.equal(normalize({}).admin, null);
  assert.equal(normalize({ admin: { password: 'x' } }).admin.username, 'admin');
  assert.throws(() => normalize({ admin: { username: 'a b' } }), /username/);
  assert.throws(() => normalize({ admin: { role: 'x' } }), /not a setting/);
});
