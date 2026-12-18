// Setting keys in a dotenv file in place: an existing line keeps its position
// and only its value changes, a new key goes at the end under a marker, and
// every other line, comments included, is left exactly as it was.
const fs = require('node:fs');

const MARKER = '# lerd typo3 plugin';

function quote(value) {
  if (value === '') return '""';
  if (/^[A-Za-z0-9_./:@%+,-]+$/.test(value)) return value;
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$') + '"';
}

function unquote(raw) {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) return v.slice(1, -1).replace(/\\(["\\$])/g, '$1');
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1);
  return v.replace(/\s+#.*$/, '');
}

function read(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) out[m[1]] = unquote(m[2]);
  }
  return out;
}

// Returns the new text and the keys whose value changed.
function apply(text, updates) {
  const lines = text === '' ? [] : text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const pending = new Map(Object.entries(updates));
  const changed = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)$/.exec(lines[i]);
    if (!m || !pending.has(m[2])) continue;
    const value = pending.get(m[2]);
    pending.delete(m[2]);
    if (unquote(m[4]) === value) continue;
    lines[i] = `${m[1]}${m[2]}${m[3]}${quote(value)}`;
    changed.push(m[2]);
  }
  if (pending.size) {
    if (!lines.includes(MARKER)) {
      if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
      lines.push(MARKER);
    }
    for (const [k, v] of pending) {
      lines.push(`${k}=${quote(v)}`);
      changed.push(k);
    }
  }
  return { text: lines.join('\n') + '\n', changed };
}

function applyFile(file, updates) {
  let text = '';
  let mode = 0o600;
  try {
    text = fs.readFileSync(file, 'utf8');
    mode = fs.statSync(file).mode & 0o777;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const result = apply(text, updates);
  if (result.changed.length) {
    const tmp = `${file}.lerd-typo3.tmp`;
    fs.writeFileSync(tmp, result.text, { mode });
    fs.renameSync(tmp, file);
  }
  return result.changed;
}

module.exports = { read, apply, applyFile, quote };
