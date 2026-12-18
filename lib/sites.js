// Which base URL each TYPO3 site configuration gives a checkout. TYPO3 takes
// the first baseVariant whose condition holds, else base, and fills %env(X)%
// from the environment, which helhum/dotenv-connector loads from .env. Read
// here without PHP, so the tab can say per checkout whether every site lands
// on a domain lerd serves for it, or on another checkout's, or on the live site.
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('./dotenv');

function unquote(v) {
  const s = v.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) return s.slice(1, -1).replace(/\\"/g, '"');
  return s.replace(/\s+#.*$/, '');
}

// base and baseVariants of one config.yaml, read line by line: the rest of a
// site configuration (imports, routes, languages) does not matter here.
function parseSiteConfig(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let base = null;
  const variants = [];
  let inVariants = false;
  let cur = null;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const top = /^([A-Za-z_][\w]*)\s*:\s*(.*)$/.exec(line);
    if (top) {
      inVariants = top[1] === 'baseVariants';
      if (top[1] === 'base') base = unquote(top[2]);
      continue;
    }
    if (!inVariants) continue;
    if (/^\s*-\s*$/.test(line)) {
      cur = { base: null, condition: null };
      variants.push(cur);
      continue;
    }
    const m = /^\s*(-\s+)?([A-Za-z_]\w*)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1]) {
      cur = { base: null, condition: null };
      variants.push(cur);
    }
    if (cur && (m[2] === 'base' || m[2] === 'condition')) cur[m[2]] = unquote(m[3]);
  }
  return { base, variants: variants.filter((v) => v.base !== null) };
}

function readSites(dir) {
  const root = path.join(dir, 'config', 'sites');
  let names = [];
  try {
    names = fs.readdirSync(root).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const id of names) {
    for (const file of ['config.yaml', 'config.yml']) {
      let text;
      try {
        text = fs.readFileSync(path.join(root, id, file), 'utf8');
      } catch {
        continue;
      }
      out.push({ id, file: path.join('config', 'sites', id, file), ...parseSiteConfig(text) });
      break;
    }
  }
  return out;
}

// ---- conditions ----

class Unknown extends Error {}

function tokenize(src) {
  const out = [];
  const re = /\s*(?:(["'])((?:\\.|(?!\1).)*)\1|(==|!=|&&|\|\||[()!,])|([A-Za-z_][\w.]*)|(\d+))/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s*$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Unknown(`cannot read ${src}`);
    i = re.lastIndex;
    if (m[1]) out.push({ t: 'str', v: m[2].replace(/\\(.)/g, '$1') });
    else if (m[3]) out.push({ t: 'op', v: m[3] });
    else if (m[4]) out.push({ t: 'id', v: m[4] });
    else out.push({ t: 'str', v: m[5] });
  }
  return out;
}

// The conditions site configs use: getenv("X"), applicationContext, == and
// !=, and/or/not, parentheses. Anything else is reported as not understood.
function evaluate(condition, ctx) {
  const tk = tokenize(condition);
  let p = 0;
  const peek = () => tk[p];
  const take = (v) => (tk[p] && tk[p].v === v ? tk[p++] : null);
  const truthy = (v) => v !== false && v !== null && v !== '' && v !== '0';
  function primary() {
    const t = tk[p++];
    if (!t) throw new Unknown('ends early');
    if (t.t === 'str') return t.v;
    if (t.t === 'op' && t.v === '(') {
      const v = or();
      if (!take(')')) throw new Unknown('missing )');
      return v;
    }
    if (t.t === 'op' && t.v === '!') return !truthy(primary());
    if (t.t === 'id') {
      if (t.v === 'not') return !truthy(primary());
      if (t.v === 'true') return true;
      if (t.v === 'false') return false;
      if (t.v === 'applicationContext') return ctx.applicationContext;
      if (t.v === 'getenv' && take('(')) {
        const name = tk[p++];
        if (!name || name.t !== 'str' || !take(')')) throw new Unknown('getenv needs one name');
        return Object.prototype.hasOwnProperty.call(ctx.env, name.v) ? ctx.env[name.v] : false;
      }
    }
    throw new Unknown(`${t.v} is not something this check knows`);
  }
  function cmp() {
    let a = primary();
    for (;;) {
      if (take('==')) a = String(a) === String(primary());
      else if (take('!=')) a = String(a) !== String(primary());
      else return a;
    }
  }
  function and() {
    let a = cmp();
    while (peek() && (peek().v === 'and' || peek().v === '&&')) {
      p++;
      const b = cmp();
      a = truthy(a) && truthy(b);
    }
    return a;
  }
  function or() {
    let a = and();
    while (peek() && (peek().v === 'or' || peek().v === '||')) {
      p++;
      const b = and();
      a = truthy(a) || truthy(b);
    }
    return a;
  }
  const v = or();
  if (p < tk.length) throw new Unknown(`cannot read past ${tk[p].v}`);
  return truthy(v);
}

function fill(base, env) {
  const keys = [];
  const missing = [];
  const url = base.replace(/%env\(([A-Za-z_][A-Za-z0-9_]*)\)%/g, (_, k) => {
    keys.push(k);
    if (!env[k]) missing.push(k);
    return env[k] || '';
  });
  return { url, keys, missing };
}

function hostOf(url) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/:?#]+)/i.exec(url);
  return m ? m[1].toLowerCase() : null;
}

// The base each site gets in one checkout, given that checkout's .env values,
// and whether lerd serves it there.
function resolveFor(site, env, { domains, others }) {
  const ctx = { env, applicationContext: env.TYPO3_CONTEXT || 'Production' };
  let chosen = null;
  let unknown = null;
  for (let i = 0; i < site.variants.length; i++) {
    const v = site.variants[i];
    let ok = false;
    try {
      ok = v.condition ? evaluate(v.condition, ctx) : true;
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      unknown = unknown || `variant ${i + 1}: ${v.condition}`;
      continue;
    }
    if (ok) {
      chosen = { from: `baseVariants ${i + 1}`, base: v.base, condition: v.condition };
      break;
    }
  }
  if (!chosen) chosen = { from: 'base', base: site.base || '' };
  const { url, keys, missing } = fill(chosen.base, env);
  const host = hostOf(url);
  const under = (h, d) => h === d || h.endsWith('.' + d);
  let status;
  let note;
  if (missing.length) {
    status = 'bad';
    note = `${missing.join(', ')} is not set in .env`;
  } else if (!host) {
    status = url.startsWith('/') ? 'ok' : 'bad';
    note = url.startsWith('/') ? 'relative base, follows the request' : `${url || 'empty'} is not a URL`;
  } else {
    // The most specific domain wins: a worktree's sits under the main one.
    const best = (list) => list.filter((d) => under(host, d)).sort((a, b) => b.length - a.length)[0] || '';
    const own = best(domains);
    const other = best(others);
    if (own && own.length >= other.length) {
      status = 'ok';
      note = '';
    } else if (other) {
      status = 'warn';
      note = `points at ${other}, another checkout of this site`;
    } else {
      status = 'bad';
      note = 'not a domain lerd serves for this checkout, so links lead away from it';
    }
  }
  if (unknown && status !== 'ok') note += `; could not evaluate ${unknown}`;
  return { id: site.id, file: site.file, url, from: chosen.from, keys, status, note };
}

function envOf(dir) {
  try {
    return dotenv.read(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  } catch {
    return {};
  }
}

// Every site's base in one checkout. The main checkout is served on the
// site's domains; a worktree on its own domain and every subdomain of it.
function check(checkout, all, overrides = null) {
  const site = checkout.site;
  const mainDomains = (site.domains && site.domains.length ? site.domains : [site.domain]).filter(Boolean);
  const wtDomains = all.filter((c) => c.worktree).map((c) => c.domain);
  const domains = checkout.worktree ? [checkout.domain] : mainDomains;
  const others = checkout.worktree ? [...mainDomains, ...wtDomains.filter((d) => d !== checkout.domain)] : wtDomains;
  const env = { ...envOf(checkout.path), ...(overrides || {}) };
  return readSites(checkout.path).map((s) => resolveFor(s, env, { domains, others }));
}

// The env keys site configurations read, so a change to one is worth a cache flush.
// Every environment variable a site configuration reads, anywhere in it
// (base URLs, Solr, ...): TYPO3 caches the configuration with them filled in.
function envKeysUsed(dir) {
  const keys = new Set();
  const root = path.join(dir, 'config', 'sites');
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return keys;
  }
  for (const id of names) {
    for (const file of ['config.yaml', 'config.yml']) {
      let text;
      try {
        text = fs.readFileSync(path.join(root, id, file), 'utf8');
      } catch {
        continue;
      }
      for (const m of text.matchAll(/%env\(\s*([A-Za-z_]\w*)\s*\)%/g)) keys.add(m[1]);
      for (const m of text.matchAll(/getenv\(\s*["']([A-Za-z_]\w*)["']\s*\)/g)) keys.add(m[1]);
    }
  }
  return keys;
}

module.exports = { parseSiteConfig, readSites, evaluate, resolveFor, check, envKeysUsed, hostOf, Unknown };
