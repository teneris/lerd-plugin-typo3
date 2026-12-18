// Solr cores for EXT:solr in lerd's Solr service, the way DDEV's typo3-solr
// add-on sets them up: the extension's configset, its solr.xml (which loads
// the TYPO3 plugin jar from typo3lib/) and one core per entry in
// .lerd/typo3.yaml, created through Solr's CoreAdmin API.
//
// lerd mounts the service's data folder at /var/solr, so Solr's home,
// /var/solr/data, is <lerd data>/data/<service>/data on this machine. The
// plugin only adds to it: the configset and typo3lib are copied in, solr.xml is
// replaced once with a backup beside it, and cores that exist are left alone.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lerdOutput } = require('./lerd');

const EXT = 'vendor/apache-solr-for-typo3/solr/Resources/Private/Solr';

function lerdDataDir() {
  const dir = process.env.LERD_PLUGIN_DIR;
  // Installed plugins live in <lerd data>/plugins/<name>.
  if (dir && path.basename(path.dirname(dir)) === 'plugins') return path.dirname(path.dirname(dir));
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'lerd');
}

function solrHome(service) {
  return path.join(lerdDataDir(), 'data', service, 'data');
}

// The lerd Solr service a site uses: the config's, else the site's own.
function serviceOf(site, config) {
  if (config && config.solr && config.solr.service) return config.solr.service;
  return (site.services || []).find((s) => /^solr(\b|-)/.test(s)) || 'solr';
}

// Where TYPO3 reaches Solr: through 127.0.0.1 and the published port when PHP
// runs on the Mac, by container name inside lerd's network otherwise.
function connection(service, services, runtime) {
  const info = (services || []).find((s) => s.name === service) || {};
  const native = runtime === 'native';
  return {
    host: native ? '127.0.0.1' : `lerd-${service}`,
    port: native ? String(info.port || info.default_port || 8983) : '8983',
    hostPort: String(info.port || info.default_port || 8983),
  };
}

// The configset the installed EXT:solr ships, or the one the config names.
function configsetOf(checkoutPath, config) {
  const dir = path.join(checkoutPath, EXT, 'configsets');
  if (config && config.solr && config.solr.configset) return config.solr.configset;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'conf', 'solrconfig.xml')));
  } catch {}
  if (!names.length) throw new Error(`no EXT:solr configset in ${path.join(EXT, 'configsets')}; run composer install first`);
  return names.sort().pop();
}

function sameTree(a, b) {
  let sa;
  let sb;
  try {
    sa = fs.statSync(a);
    sb = fs.statSync(b);
  } catch {
    return false;
  }
  if (sa.isDirectory() !== sb.isDirectory()) return false;
  if (!sa.isDirectory()) return sa.size === sb.size && Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) === 0;
  const na = fs.readdirSync(a).sort();
  const nb = fs.readdirSync(b).sort();
  return na.length === nb.length && na.every((n, i) => n === nb[i] && sameTree(path.join(a, n), path.join(b, n)));
}

// Copies src over dst unless they already match; reports whether it copied.
function sync(src, dst) {
  if (sameTree(src, dst)) return false;
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  return true;
}

async function solrApi(conn, query) {
  const res = await fetch(`http://127.0.0.1:${conn.hostPort}/solr/admin/cores?${query}&wt=json`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body.error && body.error.msg) || `Solr answered ${res.status}`);
  return body;
}

async function cores(conn) {
  return (await solrApi(conn, 'action=STATUS')).status || {};
}

async function waitUp(conn, seconds = 90) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    try {
      return await cores(conn);
    } catch (e) {
      if (Date.now() > until) throw new Error(`Solr on 127.0.0.1:${conn.hostPort} does not answer: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

// What the site's Solr has against what the config asks for.
async function check(checkout, config, ctx) {
  const wanted = (config && config.solr && config.solr.cores) || {};
  const service = serviceOf(checkout.site, config);
  const conn = connection(service, ctx.services, ctx.runtime);
  let have;
  try {
    have = await cores(conn);
  } catch (e) {
    return { service, conn, up: false, error: e.message, missing: Object.keys(wanted), cores: {} };
  }
  return { service, conn, up: true, missing: Object.keys(wanted).filter((n) => !have[n]), cores: have };
}

async function setup(checkout, config, ctx, log = console.log) {
  const wanted = (config && config.solr && config.solr.cores) || {};
  if (!Object.keys(wanted).length) throw new Error('.lerd/typo3.yaml names no solr cores (solr: cores: core_de: german/schema.xml)');
  const ext = path.join(checkout.site.path, EXT);
  if (!fs.existsSync(ext)) throw new Error(`EXT:solr is not installed in ${checkout.site.path} (${EXT} is missing)`);
  const service = serviceOf(checkout.site, config);
  const conn = connection(service, ctx.services, ctx.runtime);
  const home = solrHome(service);
  if (!fs.existsSync(home)) {
    log(`$ lerd service start ${service}`);
    lerdOutput(['service', 'start', service]);
    await waitUp(conn);
  }
  if (!fs.existsSync(home)) throw new Error(`lerd's ${service} keeps no Solr home at ${home}; is ${service} installed (lerd service list)?`);
  const configset = configsetOf(checkout.site.path, config);

  let restart = false;
  if (sync(path.join(ext, 'typo3lib'), path.join(home, 'typo3lib'))) {
    log(`copied EXT:solr's typo3lib into ${service}`);
    restart = true;
  }
  const xml = path.join(home, 'solr.xml');
  const current = fs.existsSync(xml) ? fs.readFileSync(xml, 'utf8') : '';
  if (!/typo3lib/.test(current)) {
    if (current && !fs.existsSync(xml + '.lerd-typo3.bak')) fs.writeFileSync(xml + '.lerd-typo3.bak', current);
    fs.copyFileSync(path.join(ext, 'solr.xml'), xml);
    log(`put EXT:solr's solr.xml into ${service} (the old one is solr.xml.lerd-typo3.bak)`);
    restart = true;
  }
  if (sync(path.join(ext, 'configsets', configset), path.join(home, 'configsets', configset))) {
    log(`copied the configset ${configset} into ${service}`);
    restart = true;
  }
  if (restart) {
    log(`$ lerd service restart ${service}`);
    const r = lerdOutput(['service', 'restart', service]);
    if (r.status !== 0) throw new Error(`lerd service restart ${service} failed: ${`${r.stderr}${r.stdout}`.trim()}`);
  }
  const have = await waitUp(conn);
  const made = [];
  for (const [name, schema] of Object.entries(wanted)) {
    if (have[name]) {
      log(`core ${name} is there already, left as it is`);
      continue;
    }
    const q = new URLSearchParams({ action: 'CREATE', name, configSet: configset, schema, dataDir: 'data' });
    await solrApi(conn, q.toString());
    made.push(name);
    log(`created core ${name} (${configset}, ${schema})`);
  }
  log(`TYPO3 reaches it on ${conn.host}:${conn.port}, path /: {{solr_host}} and {{solr_port}} in .lerd/typo3.yaml`);
  return made;
}

module.exports = { EXT, solrHome, serviceOf, connection, configsetOf, sameTree, check, setup, lerdDataDir };
