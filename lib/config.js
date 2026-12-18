// The project's .lerd/typo3.yaml: its servers, the tables a pull leaves out, the
// .env keys each checkout gets and the TYPO3 commands run after a pull. It is
// committed and shared by the team, so it holds no secrets, and everything in it
// is checked before use: it is someone else's text as far as this machine goes.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('./yaml');

const FILE = path.join('.lerd', 'typo3.yaml');

const DEFAULT_EXCLUDES = [
  'cache_*',
  'cf_*',
  'be_sessions',
  'fe_sessions',
  'sys_history',
  'sys_lockedrecords',
  'sys_log',
  'sys_file_processedfile',
  'tx_extensionmanager_*',
];

const DEFAULT_AFTER_PULL = ['database:updateschema', 'extension:setup', 'cache:flush'];

// Folders a files pull copies, relative to the project, and what it leaves
// out of them: TYPO3 makes processed images and temp files again by itself.
const DEFAULT_FILES = ['public/fileadmin'];
const DEFAULT_EXCLUDE_FILES = ['_processed_/', '_temp_/'];

// Folders a files pull never writes into: code, config and the repository.
const NEVER_FILES = ['.git', '.lerd', '.env', 'config', 'vendor', 'packages', 'var', 'public/typo3conf', 'public/_assets', 'public/index.php'];

function fail(msg) {
  throw new Error(`${FILE}: ${msg}`);
}

function str(v, where) {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v !== 'string') fail(`${where} must be a single value`);
  return v;
}

function checkEnvironment(name, raw) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) fail(`environment name ${name} may only use letters, digits, - and _`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`environments.${name} must be a map with ssh and path`);
  const env = { name };
  env.ssh = str(raw.ssh, `environments.${name}.ssh`);
  env.path = str(raw.path, `environments.${name}.path`);
  if (!env.ssh || !env.path) fail(`environments.${name} needs ssh (user@host) and path (the project's folder on the server)`);
  // Never starting with "-", so ssh cannot read the host as one of its options.
  if (!/^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.:-]*$/.test(env.ssh) || env.ssh.startsWith('-')) fail(`environments.${name}.ssh: ${env.ssh} is not user@host`);
  if (!env.path.startsWith('/') || /[\0\n]/.test(env.path)) fail(`environments.${name}.path must be an absolute path on the server`);
  env.path = env.path.replace(/\/+$/, '') || '/';
  const port = str(raw.port, `environments.${name}.port`);
  if (port !== undefined) {
    if (!/^\d{1,5}$/.test(port)) fail(`environments.${name}.port: ${port} is not a port`);
    env.port = port;
  }
  env.php = str(raw.php, `environments.${name}.php`) || 'php';
  if (!/^[A-Za-z0-9_./-]+$/.test(env.php) || env.php.startsWith('-')) fail(`environments.${name}.php must be a command name or path, like php8.4 or /usr/bin/php`);
  env.console = str(raw.console, `environments.${name}.console`) || 'vendor/bin/typo3';
  if (!/^[A-Za-z0-9_./-]+$/.test(env.console) || env.console.startsWith('-') || env.console.split('/').includes('..')) fail(`environments.${name}.console must be a path inside the project, like vendor/bin/typo3`);
  if (raw.exclude_tables !== undefined) env.exclude_tables = checkTables(raw.exclude_tables, `environments.${name}.exclude_tables`);
  if (raw.files !== undefined) env.files = checkFolders(raw.files, `environments.${name}.files`);
  if (raw.exclude_files !== undefined) env.exclude_files = checkPatterns(raw.exclude_files, `environments.${name}.exclude_files`);
  for (const key of Object.keys(raw)) {
    if (!['ssh', 'path', 'port', 'php', 'console', 'exclude_tables', 'files', 'exclude_files'].includes(key)) fail(`environments.${name}.${key} is not a setting this plugin knows`);
  }
  return env;
}

function checkTables(list, where) {
  if (!Array.isArray(list)) fail(`${where} must be a list`);
  return list.map((t) => {
    const s = String(t);
    if (!/^[A-Za-z0-9_$*]+$/.test(s)) fail(`${where}: ${s} is not a table name; use * as a wildcard, like cache_*`);
    return s;
  });
}

// A folder inside the project, the same on the server and here, like
// public/fileadmin. Never the project itself, nor code or config.
function checkFolder(v, where) {
  const s = String(v).replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/.test(s) || s.split('/').some((p) => p === '' || p === '.' || p === '..')) fail(`${where}: ${v} is not a folder inside the project, like public/fileadmin`);
  const blocked = NEVER_FILES.find((n) => s === n || s.startsWith(n + '/') || n.startsWith(s + '/'));
  if (blocked) fail(`${where}: ${s} holds code or config (${blocked}), which a files pull never overwrites`);
  return s;
}

function checkFolders(list, where) {
  if (list === null) return [];
  if (!Array.isArray(list)) fail(`${where} must be a list of folders, like [public/fileadmin]`);
  const out = list.map((v) => checkFolder(v, where));
  for (const a of out) for (const b of out) if (a !== b && b.startsWith(a + '/')) fail(`${where}: ${b} is inside ${a} already`);
  return [...new Set(out)];
}

// rsync exclude patterns: a bare name matches at any depth, a trailing slash
// means a folder, a leading slash anchors it to the pulled folder.
function checkPatterns(list, where) {
  if (list === null) return [];
  if (!Array.isArray(list)) fail(`${where} must be a list, like [_processed_/, _temp_/]`);
  return list.map((v) => {
    const s = String(v);
    if (!/^[A-Za-z0-9_.*?\/\[\]-]+$/.test(s) || s.startsWith('-') || s.split('/').includes('..')) fail(`${where}: ${s} is not a file pattern, like _processed_/ or *.zip`);
    return s;
  });
}

function checkEnvMap(map, where) {
  if (map === null || map === undefined) return {};
  if (typeof map !== 'object' || Array.isArray(map)) fail(`${where} must be a map of KEY: value`);
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) fail(`${where}: ${k} is not an env variable name`);
    const value = v === null ? '' : str(v, `${where}.${k}`);
    if (/[\r\n\0]/.test(value)) fail(`${where}.${k} may not hold a line break`);
    out[k] = value;
  }
  return out;
}

function checkCommands(list) {
  if (list === undefined) list = DEFAULT_AFTER_PULL;
  if (list === null) return [];
  if (!Array.isArray(list)) fail('after_pull must be a list of TYPO3 commands, like [extension:setup, cache:flush]');
  return list.map((c) => {
    const args = String(c).trim().split(/\s+/).filter(Boolean);
    if (!args.length || !/^[a-z][a-z0-9:_.-]*$/i.test(args[0]) || args.some((a) => !/^[A-Za-z0-9:=_.,/-]+$/.test(a))) {
      fail(`after_pull: ${c} is not a TYPO3 command with plain arguments`);
    }
    return args;
  });
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a map');
  for (const key of Object.keys(raw)) {
    if (!['environments', 'default', 'exclude_tables', 'env', 'worktree_env', 'after_pull', 'admin', 'database', 'settings', 'files', 'exclude_files', 'vite', 'solr'].includes(key)) fail(`${key} is not a setting this plugin knows`);
  }
  const environments = {};
  for (const [name, env] of Object.entries(raw.environments || {})) environments[name] = checkEnvironment(name, env);
  const def = str(raw.default, 'default');
  if (def && !environments[def]) fail(`default names ${def}, which is not under environments`);
  const database = {};
  if (raw.database !== undefined && raw.database !== null) {
    if (typeof raw.database !== 'object' || Array.isArray(raw.database)) fail('database must be a map');
    for (const [k, v] of Object.entries(raw.database)) {
      if (!['name', 'host', 'port', 'user', 'password'].includes(k)) fail(`database.${k} is not a setting this plugin knows`);
      const s = str(v, `database.${k}`);
      if (s !== undefined && /[\r\n\0]/.test(s)) fail(`database.${k} may not hold a line break`);
      database[k] = s;
    }
  }
  let settings = 'config/system/settings.php';
  if (raw.settings !== undefined) {
    settings = str(raw.settings, 'settings');
    if (!settings || path.isAbsolute(settings) || settings.split(/[\\/]/).includes('..')) fail('settings must be a path inside the project');
  }
  let admin = null;
  if (raw.admin !== undefined && raw.admin !== null && raw.admin !== false) {
    if (typeof raw.admin !== 'object' || Array.isArray(raw.admin)) fail('admin must be a map with username and password');
    for (const k of Object.keys(raw.admin)) if (!['username', 'password'].includes(k)) fail(`admin.${k} is not a setting this plugin knows`);
    const username = str(raw.admin.username, 'admin.username') || 'admin';
    if (!/^[A-Za-z0-9_.@-]{1,50}$/.test(username)) fail('admin.username may only use letters, digits, _ . @ and -');
    const password = str(raw.admin.password, 'admin.password');
    if (password !== undefined && /[\r\n\0]/.test(password)) fail('admin.password may not hold a line break');
    admin = { username, password };
  }
  // vite: true (or {subdomain: vite}) serves Vite's dev server on
  // vite.<checkout domain>, through a local nginx rule the plugin keeps.
  let vite = null;
  if (raw.vite === true) vite = { subdomain: 'vite' };
  else if (raw.vite && typeof raw.vite === 'object' && !Array.isArray(raw.vite)) {
    for (const k of Object.keys(raw.vite)) if (k !== 'subdomain') fail(`vite.${k} is not a setting this plugin knows`);
    const sub = str(raw.vite.subdomain, 'vite.subdomain') || 'vite';
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(sub)) fail('vite.subdomain must be one DNS label, like vite');
    vite = { subdomain: sub };
  } else if (raw.vite !== undefined && raw.vite !== null && raw.vite !== false) fail('vite must be true, false or a map with subdomain');
  // solr: the lerd Solr service, EXT:solr's configset and the cores to create,
  // each a name and its schema inside the configset, like german/schema.xml.
  let solr = null;
  if (raw.solr !== undefined && raw.solr !== null && raw.solr !== false) {
    if (typeof raw.solr !== 'object' || Array.isArray(raw.solr)) fail('solr must be a map with cores');
    for (const k of Object.keys(raw.solr)) if (!['service', 'configset', 'cores'].includes(k)) fail(`solr.${k} is not a setting this plugin knows`);
    const service = str(raw.solr.service, 'solr.service');
    if (service !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(service)) fail('solr.service must be a lerd service name, like solr');
    const configset = str(raw.solr.configset, 'solr.configset');
    if (configset !== undefined && !/^[A-Za-z0-9_.-]+$/.test(configset)) fail('solr.configset must be a configset folder name, like ext_solr_12_1_0');
    const cores = {};
    if (!raw.solr.cores || typeof raw.solr.cores !== 'object' || Array.isArray(raw.solr.cores)) fail('solr.cores must map core names to schemas, like core_de: german/schema.xml');
    for (const [name, schema] of Object.entries(raw.solr.cores)) {
      if (!/^[A-Za-z0-9_-]+$/.test(name)) fail(`solr.cores: ${name} is not a core name`);
      const s = str(schema, `solr.cores.${name}`);
      if (!s || !/^[A-Za-z0-9_/.-]+\.xml$/.test(s) || s.split('/').includes('..')) fail(`solr.cores.${name} must be a schema inside the configset, like german/schema.xml`);
      cores[name] = s;
    }
    solr = { service, configset, cores };
  }
  return {
    solr,
    vite,
    admin,
    environments,
    default: def,
    exclude_tables: raw.exclude_tables === undefined ? DEFAULT_EXCLUDES.slice() : raw.exclude_tables === null ? [] : checkTables(raw.exclude_tables, 'exclude_tables'),
    env: checkEnvMap(raw.env, 'env'),
    worktree_env: checkEnvMap(raw.worktree_env, 'worktree_env'),
    after_pull: checkCommands(raw.after_pull),
    files: raw.files === undefined ? DEFAULT_FILES.slice() : checkFolders(raw.files, 'files'),
    exclude_files: raw.exclude_files === undefined ? DEFAULT_EXCLUDE_FILES.slice() : checkPatterns(raw.exclude_files, 'exclude_files'),
    database,
    settings,
  };
}

function load(projectPath) {
  const file = path.join(projectPath, FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return normalize(yaml.parse(text, FILE));
}

function pickEnvironment(config, name) {
  const names = Object.keys(config.environments);
  if (!names.length) fail('has no environments to pull from');
  if (name) {
    if (!config.environments[name]) fail(`has no environment ${name}; it has ${names.join(', ')}`);
    return config.environments[name];
  }
  if (config.default) return config.environments[config.default];
  if (names.length === 1) return config.environments[names[0]];
  throw new Error(`${FILE} has ${names.join(', ')}; name one, or set default:`);
}

module.exports = { FILE, DEFAULT_EXCLUDES, DEFAULT_AFTER_PULL, DEFAULT_FILES, DEFAULT_EXCLUDE_FILES, NEVER_FILES, load, normalize, pickEnvironment };
