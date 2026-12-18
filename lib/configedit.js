// Edits one environment of .lerd/typo3.yaml in place, as text, so every other
// line, comments included, stays as the team wrote it.

const FIELDS = ['ssh', 'path', 'port', 'php', 'console'];

function yamlValue(v) {
  const s = String(v);
  return /^[A-Za-z0-9_./@:-]+$/.test(s) && !/^(true|false|null|~|-?\d+)$/.test(s) ? s : JSON.stringify(s);
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function isContent(line) {
  const t = line.trim();
  return t !== '' && !t.startsWith('#');
}

// [start, end) of the top-level key's block, header line included.
function topBlock(lines, key) {
  const re = new RegExp(`^${key}\\s*:`);
  const start = lines.findIndex((l) => re.test(l));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && (!isContent(lines[end]) || indentOf(lines[end]) > 0)) end++;
  // Trailing blank lines and comments belong to whatever follows.
  while (end > start + 1 && !isContent(lines[end - 1])) end--;
  return [start, end];
}

function envBlock(lines, [start, end], name) {
  let childIndent = null;
  for (let i = start + 1; i < end; i++) {
    if (!isContent(lines[i])) continue;
    if (childIndent === null) childIndent = indentOf(lines[i]);
    const m = /^\s*("?)([A-Za-z0-9_-]+)\1\s*:\s*$/.exec(lines[i]);
    if (indentOf(lines[i]) === childIndent && m && m[2] === name) {
      let j = i + 1;
      while (j < end && (!isContent(lines[j]) || indentOf(lines[j]) > childIndent)) j++;
      while (j > i + 1 && !isContent(lines[j - 1])) j--;
      return { from: i, to: j, indent: childIndent };
    }
  }
  return { from: null, to: null, indent: childIndent === null ? 2 : childIndent };
}

function tableList(tables, pad) {
  return tables.map((t) => `${pad}- ${yamlValue(t)}`);
}

function render(name, fields, indent, kept = []) {
  const pad = ' '.repeat(indent);
  const out = [`${pad}${name}:`];
  for (const f of FIELDS) {
    const v = fields[f];
    if (v !== undefined && v !== null && String(v).trim() !== '') out.push(`${pad}  ${f}: ${yamlValue(String(v).trim())}`);
  }
  if (Array.isArray(fields.exclude_tables)) {
    out.push(`${pad}  exclude_tables:${fields.exclude_tables.length ? '' : ' []'}`, ...tableList(fields.exclude_tables, `${pad}    `));
  }
  return out.concat(kept);
}

// Lines of the old block this form does not manage, like exclude_tables.
function keptLines(lines, block, managed = FIELDS) {
  const kept = [];
  let keep = false;
  for (let i = block.from + 1; i < block.to; i++) {
    const l = lines[i];
    if (indentOf(l) === block.indent + 2 && isContent(l)) {
      const key = l.trim().split(':')[0];
      keep = !managed.includes(key);
    }
    if (keep) kept.push(l);
  }
  return kept;
}

function setDefault(lines, name) {
  const block = topBlock(lines, 'default');
  if (block) lines.splice(block[0], block[1] - block[0], `default: ${yamlValue(name)}`);
  else {
    const env = topBlock(lines, 'environments');
    lines.splice(env ? env[1] : lines.length, 0, `default: ${yamlValue(name)}`);
  }
}

function clearDefault(lines, name) {
  const block = topBlock(lines, 'default');
  if (!block) return;
  const v = lines[block[0]].replace(/^default\s*:\s*/, '').replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim();
  if (v === name) lines.splice(block[0], block[1] - block[0]);
}

function setEnvironment(text, oldName, name, fields, makeDefault) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name || '')) throw new Error('the name may only use letters, digits, - and _');
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length === 1 && lines[0] === '') lines.length = 0;
  let env = topBlock(lines, 'environments');
  if (!env) {
    lines.unshift('environments:');
    env = [0, 1];
  }
  if (oldName !== name) {
    const clash = envBlock(lines, env, name);
    if (clash.from !== null) throw new Error(`there already is an environment ${name}`);
  }
  const block = envBlock(lines, env, oldName || name);
  if (block.from !== null) {
    const managed = 'exclude_tables' in fields ? [...FIELDS, 'exclude_tables'] : FIELDS;
    lines.splice(block.from, block.to - block.from, ...render(name, fields, block.indent, keptLines(lines, block, managed)));
  } else {
    if (oldName) throw new Error(`no environment ${oldName}`);
    // An empty `environments:` or `environments: {}` gets its first entry.
    lines[env[0]] = 'environments:';
    lines.splice(env[1], 0, ...render(name, fields, block.indent));
  }
  if (makeDefault) setDefault(lines, name);
  else if (oldName) clearDefault(lines, oldName);
  return lines.join('\n') + '\n';
}

// A project-wide list, like exclude_tables or files, replaced in place or
// added after the first of the keys in after that the file has.
function setTopList(text, key, items, after) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length === 1 && lines[0] === '') lines.length = 0;
  const rendered = items.length ? [`${key}:`, ...tableList(items, '  ')] : [`${key}: []`];
  const block = topBlock(lines, key);
  if (block) lines.splice(block[0], block[1] - block[0], ...rendered);
  else {
    const prev = after.map((k) => topBlock(lines, k)).find(Boolean);
    const at = prev ? prev[1] : lines.length;
    lines.splice(at, 0, '', ...rendered);
  }
  return lines.join('\n') + '\n';
}

// The project-wide list of tables a pull leaves out.
function setExcludes(text, tables) {
  return setTopList(text, 'exclude_tables', tables, ['default', 'environments']);
}

// The folders a files pull copies, and what it leaves out of them.
function setFiles(text, folders, excludes) {
  const withFolders = setTopList(text, 'files', folders, ['exclude_tables', 'default', 'environments']);
  return setTopList(withFolders, 'exclude_files', excludes, ['files']);
}

function removeEnvironment(text, name) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const env = topBlock(lines, 'environments');
  const block = env && envBlock(lines, env, name);
  if (!block || block.from === null) throw new Error(`no environment ${name}`);
  lines.splice(block.from, block.to - block.from);
  clearDefault(lines, name);
  return lines.join('\n') + '\n';
}

module.exports = { setEnvironment, setExcludes, setFiles, removeEnvironment, FIELDS };
