const test = require('node:test');
const assert = require('node:assert');
const { parse } = require('../lib/snapshots');

test('reads lerd db:snapshots table, empty columns included', () => {
  const out = `NAME                                CREATED              DATABASE  SIZE     BRANCH  RETENTION
before-typo3-pull-20261218-180102   2026-12-18 18:01:02  swu       41.2 MB          kept
nightly-20261217-020000             2026-12-17 02:00:00  swu       40.9 MB  main    7d
`;
  const s = parse(out);
  assert.equal(s.length, 2);
  assert.deepEqual(s[0], { name: 'before-typo3-pull-20261218-180102', created: '2026-12-18 18:01:02', database: 'swu', size: '41.2 MB' });
  assert.deepEqual(parse('No snapshots.'), []);
});
