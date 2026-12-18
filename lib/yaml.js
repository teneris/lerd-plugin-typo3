// A small reader for the YAML a .lerd/typo3.yaml needs: nested maps by
// indentation, lists of scalars (block `- x` or inline `[x, y]`), quoted and
// plain scalars and comments. Anchors, multi-line strings and flow maps are
// refused rather than guessed at, so a file means what it looks like.

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function scalar(raw, where) {
  const v = raw.trim();
  if (v === '') return '';
  if (v.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(v)) throw new Error(`${where}: unterminated "string"`);
    return JSON.parse(v);
  }
  if (v.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(v)) throw new Error(`${where}: unterminated 'string'`);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!|>{]/.test(v)) throw new Error(`${where}: anchors, tags, block strings and {maps} are not supported here`);
  if (v.startsWith('[')) {
    if (!v.endsWith(']')) throw new Error(`${where}: unterminated [list]`);
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let cur = '';
    let quote = null;
    for (const c of inner) {
      if (quote) {
        cur += c;
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
        cur += c;
      } else if (c === ',') {
        items.push(scalar(cur, where));
        cur = '';
      } else {
        cur += c;
      }
    }
    items.push(scalar(cur, where));
    return items;
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  if (/^-?\d+$/.test(v)) return Number(v);
  return v;
}

function parse(text, name = 'yaml') {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (raw.includes('\t') && /^\s*\t/.test(raw)) throw new Error(`${name}:${i + 1}: indent with spaces, not tabs`);
    const line = stripComment(raw).replace(/\s+$/, '');
    if (line.trim() === '' || line.trim() === '---') return;
    lines.push({ indent: line.length - line.trimStart().length, text: line.trim(), no: i + 1 });
  });

  let pos = 0;
  function block(indent) {
    const first = lines[pos];
    if (first.text.startsWith('- ') || first.text === '-') {
      const list = [];
      while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
        const l = lines[pos++];
        const where = `${name}:${l.no}`;
        const item = l.text.slice(1).trim();
        if (/^[^"'[][^:]*:(\s|$)/.test(item)) throw new Error(`${where}: lists of maps are not supported here`);
        list.push(scalar(item, where));
      }
      return list;
    }
    const map = {};
    while (pos < lines.length && lines[pos].indent === indent) {
      const l = lines[pos++];
      const where = `${name}:${l.no}`;
      const m = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*))?$/.exec(l.text);
      if (!m) throw new Error(`${where}: expected "key: value"`);
      const key = String(scalar(m[1], where));
      if (key === '<<') throw new Error(`${where}: merge keys are not supported here`);
      if (Object.prototype.hasOwnProperty.call(map, key)) throw new Error(`${where}: ${key} appears twice`);
      const rest = m[2] === undefined ? '' : m[2];
      if (rest !== '') {
        map[key] = scalar(rest, where);
      } else if (pos < lines.length && lines[pos].indent > indent) {
        map[key] = block(lines[pos].indent);
      } else if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith('-')) {
        map[key] = block(indent);
      } else {
        map[key] = null;
      }
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new Error(`${name}:${lines[pos].no}: unexpected indentation`);
    return map;
  }

  if (!lines.length) return {};
  if (lines[0].indent !== 0) throw new Error(`${name}:${lines[0].no}: unexpected indentation`);
  const out = block(0);
  if (pos < lines.length) throw new Error(`${name}:${lines[pos].no}: unexpected indentation`);
  return out;
}

module.exports = { parse };
