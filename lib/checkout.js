// A checkout is the site's main folder or one of its git worktrees: each has
// its own folder, domain and possibly database, and gets its own .env values.
const fs = require('node:fs');
const path = require('node:path');

function engineOf(service) {
  if (/^(mysql|mariadb)(-|$)/.test(service || '')) return 'mysql';
  if (/^postgres(-|$)/.test(service || '')) return 'postgres';
  return null;
}

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function inside(dir, parent) {
  const rel = path.relative(real(parent), real(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkoutsOf(site) {
  const main = { site, worktree: null, path: site.path, domain: site.domain, branch: '' };
  const wts = (site.worktrees || []).map((wt) => ({ site, worktree: wt, path: wt.path, domain: wt.domain, branch: wt.branch }));
  return [main, ...wts];
}

// The checkout a command runs in: the worktree lerd names, else the one whose
// folder holds the working directory, else the site's main folder.
function resolveCheckout(sites, { siteName, branch, cwd } = {}) {
  let site = siteName ? sites.find((s) => s.name === siteName) : null;
  if (siteName && !site) throw new Error(`no lerd site named ${siteName}`);
  if (!site && cwd) {
    // The deepest match wins, since worktrees can sit inside the main folder.
    let best = null;
    for (const s of sites) {
      for (const c of checkoutsOf(s)) {
        if (c.path && inside(cwd, c.path) && (!best || real(c.path).length > real(best.path).length)) best = c;
      }
    }
    if (best) return best;
  }
  if (!site) throw new Error('run this inside a linked TYPO3 project, or name the site');
  const all = checkoutsOf(site);
  if (branch) {
    const c = all.find((x) => x.worktree && (x.branch === branch || x.worktree.git_branch === branch));
    if (!c) throw new Error(`${site.name} has no worktree for ${branch}`);
    return c;
  }
  if (cwd) {
    let best = null;
    for (const c of all) if (inside(cwd, c.path) && (!best || real(c.path).length > real(best.path).length)) best = c;
    if (best) return best;
  }
  return all[0];
}

// The worktree a worktree.added hook names, by its git name: usually the
// folder's base name, which lerd may have derived from the branch.
function findWorktree(site, name) {
  return checkoutsOf(site).find((c) => c.worktree && (path.basename(c.path) === name || c.branch === name || c.worktree.git_branch === name)) || null;
}

function databaseService(site) {
  const fromTargets = (site.databases || []).find((d) => engineOf(d.service));
  if (fromTargets) return fromTargets.service;
  return (site.services || []).find((s) => engineOf(s)) || null;
}

// The lerd database a checkout uses. The project's own setting wins; then the
// name lerd reads from the site's .env, then the one lerd's framework wiring
// chose, then the site's name. A worktree with a database of its own uses that.
function databaseName(checkout, config) {
  const { site, worktree } = checkout;
  if (worktree && worktree.db_isolated && worktree.db_database) return worktree.db_database;
  if (config.database.name) return config.database.name;
  if (site.db_database) return site.db_database;
  const target = (site.databases || []).find((d) => engineOf(d.service));
  if (target && target.database) return target.database;
  return site.name.replace(/[^A-Za-z0-9_]/g, '_');
}

function siteScheme(site) {
  return site.tls ? 'https' : 'http';
}

function checkoutUrl(checkout) {
  const port = checkout.site.url_port ? `:${checkout.site.url_port}` : '';
  return `${siteScheme(checkout.site)}://${checkout.domain}${port}/`;
}

// How PHP in this checkout reaches the database service.
function connection(service, services, runtime, override = {}) {
  const engine = engineOf(service);
  const info = (services || []).find((s) => s.name === service) || {};
  const containerPort = engine === 'postgres' ? '5432' : '3306';
  const native = runtime === 'native';
  return {
    host: override.host || (native ? '127.0.0.1' : `lerd-${service}`),
    port: override.port || (native ? String(info.port || info.default_port || containerPort) : containerPort),
    user: override.user || (engine === 'postgres' ? 'postgres' : 'root'),
    password: override.password !== undefined ? override.password : 'lerd',
  };
}

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

function render(template, values, where) {
  return template.replace(PLACEHOLDER, (_, key) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) {
      throw new Error(`${where}: {{${key}}} is not a placeholder this plugin knows (${Object.keys(values).join(', ')})`);
    }
    return values[key];
  });
}

function placeholders(checkout, database, conn, service, vite = null, solr = null) {
  const port = checkout.site.url_port ? `:${checkout.site.url_port}` : '';
  const values = {
    vite_url: `${siteScheme(checkout.site)}://${(vite && vite.subdomain) || 'vite'}.${checkout.domain}${port}/`,
    scheme: siteScheme(checkout.site),
    domain: checkout.domain,
    url: checkoutUrl(checkout),
    branch: checkout.branch || '',
    site: checkout.site.name,
    database,
    db_service: service || '',
    db_host: conn.host,
    db_port: conn.port,
    db_user: conn.user,
    db_password: conn.password,
    solr_host: (solr && solr.host) || 'lerd-solr',
    solr_port: (solr && solr.port) || '8983',
  };
  // Where TYPO3's processor_path should point on this machine: Homebrew's bin
  // for native PHP, /usr/bin/ in lerd's image. Looked up only when used.
  Object.defineProperty(values, 'gfx_path', { enumerable: true, get: () => (gfxPathMemo ??= require('./doctor').gfxPath()) });
  return values;
}
let gfxPathMemo;

// The .env values one checkout gets: env for all, worktree_env on top for a worktree.
function envValues(checkout, config, values) {
  const out = {};
  for (const [k, v] of Object.entries(config.env)) out[k] = render(v, values, `env.${k}`);
  if (checkout.worktree) for (const [k, v] of Object.entries(config.worktree_env)) out[k] = render(v, values, `worktree_env.${k}`);
  return out;
}

module.exports = { engineOf, checkoutsOf, resolveCheckout, findWorktree, databaseService, databaseName, checkoutUrl, connection, render, placeholders, envValues, inside };
