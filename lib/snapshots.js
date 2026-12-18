// lerd's database snapshots of a checkout's database, for the tab's list and
// its restore button.
const { lerdOutput } = require('./lerd');

// lerd db:snapshots prints a table, NAME CREATED DATABASE SIZE BRANCH
// RETENTION, its columns split on runs of spaces.
function parse(out) {
  const lines = out.split('\n').filter((l) => l.trim());
  const head = lines.findIndex((l) => /^\s*NAME\s{2,}CREATED/.test(l));
  if (head === -1) return [];
  return lines.slice(head + 1).map((l) => {
    const [name, created, database, size] = l.trim().split(/\s{2,}/);
    return { name, created: created || '', database: database || '', size: size || '' };
  }).filter((s) => s.name && /^[\w.:-]+$/.test(s.name));
}

function list(service, database, cwd) {
  const r = lerdOutput(['db:snapshots', '-s', service, '-d', database], cwd);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim() || 'lerd db:snapshots failed');
  return parse(r.stdout).filter((s) => !s.database || s.database === database);
}

function restore(service, database, name, cwd) {
  if (!/^[\w.:-]+$/.test(name)) throw new Error(`${name} is not a snapshot name`);
  if (!list(service, database, cwd).some((s) => s.name === name)) throw new Error(`no snapshot ${name} of ${database}`);
  const r = lerdOutput(['db:restore', name, '-s', service, '-d', database, '--force'], cwd);
  return { ok: r.status === 0, log: `${r.stdout}${r.stderr}`.trim() };
}

module.exports = { parse, list, restore };
