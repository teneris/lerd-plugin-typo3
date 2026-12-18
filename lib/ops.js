// The two things the plugin does to a checkout: write its .env values, and
// replace its database with a server's.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { api, lerd, lerdOutput, phpRuntime, TYPO3 } = require('./lerd');
const co = require('./checkout');
const git = require('./git');
const dotenv = require('./dotenv');
const remote = require('./remote');
const { FILE, pickEnvironment } = require('./config');
const { Steps, mb, live } = require('./progress');
const cancel = require('./cancel');
const siteConfig = require('./sites');

const log = (...a) => console.log(...a);

async function context() {
  const [sites, services] = await Promise.all([api('/api/sites'), api('/api/services').catch(() => [])]);
  return { sites, services, runtime: phpRuntime() };
}

function connectionFor(checkout, config, ctx) {
  const service = co.databaseService(checkout.site);
  const database = co.databaseName(checkout, config);
  const conn = co.connection(service, ctx.services, ctx.runtime, config.database);
  return { service, database, conn };
}

// Writes the configured keys into the checkout's .env, which must be a file
// git ignores. A worktree without a .env gets a copy of the main folder's
// first, since TYPO3 needs the rest of it too and lerd does not carry it over
// for TYPO3. Returns the keys that changed.
function writeEnv(checkout, config, ctx, { restoreSettings = false, flush = false } = {}) {
  const label = checkout.worktree ? `${checkout.site.name} (${checkout.branch})` : checkout.site.name;
  const keys = Object.keys(config.env).length + (checkout.worktree ? Object.keys(config.worktree_env).length : 0);
  const changed = [];
  if (keys) {
    if (!git.safeToWrite(checkout.path, '.env')) {
      throw new Error(`${label}: .env is not ignored by git, so local values could end up in a commit; add /.env to .gitignore first`);
    }
    const file = path.join(checkout.path, '.env');
    if (checkout.worktree && !fs.existsSync(file)) {
      const main = path.join(checkout.site.path, '.env');
      if (fs.existsSync(main)) {
        fs.copyFileSync(main, file, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(file, fs.statSync(main).mode & 0o777);
        log(`${label}: copied .env from the main checkout`);
      }
    }
    const { service, database, conn } = connectionFor(checkout, config, ctx);
    const values = co.envValues(checkout, config, co.placeholders(checkout, database, conn, service, config.vite, require('./solr').connection(require('./solr').serviceOf(checkout.site, config), ctx.services, ctx.runtime)));
    changed.push(...dotenv.applyFile(file, values));
    log(changed.length ? `${label}: .env now sets ${changed.join(', ')}` : `${label}: .env already up to date`);
  }
  guardSettings(checkout, config, label, restoreSettings);
  localNginx(checkout, config, label);
  if (flush) flushForSites(checkout, label, changed);
  reportSites(checkout, ctx, label);
  return changed;
}

// The plugin's rules in this checkout's local nginx override: /typo3/ to the
// backend entry point on TYPO3 up to 12, and vite.<domain> onto lerd's
// /@lerd-vite/ when asked for. Never fails the rest: it says what to do instead.
function localNginx(checkout, config, label) {
  try {
    for (const added of require('./nginx').ensure(checkout, config.vite)) {
      log({
        vite: `${label}: nginx now serves Vite's dev server on ${config.vite && config.vite.subdomain}.${checkout.domain}`,
        backend: `${label}: nginx now sends /typo3/ to TYPO3's backend entry point`,
        csp: `${label}: nginx now sends fileadmin's Content-Security-Policy`,
      }[added]);
    }
  } catch (e) {
    console.error(`${label}: could not add the plugin's nginx rules for ${checkout.domain}: ${e.message}`);
  }
}

// TYPO3 keeps site configurations in its cache with %env()% already filled
// in, so a new base URL in .env shows only after a flush. Only when a key a
// site configuration reads changed, and the checkout has a cache to flush.
function flushForSites(checkout, label, changed) {
  const used = siteConfig.envKeysUsed(checkout.path);
  if (!changed.some((k) => used.has(k))) return;
  if (!fs.existsSync(path.join(checkout.path, 'var', 'cache')) || !fs.existsSync(path.join(checkout.path, 'vendor', 'bin', 'typo3'))) return;
  const r = lerdOutput([...TYPO3, 'cache:flush', '-n'], checkout.path);
  log(r.status === 0 ? `${label}: flushed TYPO3's caches, so the site configuration reads the new values` : `${label}: typo3 cache:flush failed; run it before you open the site (${(r.stderr || r.stdout).trim().split('\n').pop()})`);
}

// The base URL each TYPO3 site gets in this checkout, and what is off.
function reportSites(checkout, ctx, label) {
  const all = co.checkoutsOf(checkout.site);
  for (const s of siteConfig.check(checkout, all)) {
    const line = `${label}: site ${s.id} → ${s.url || '(none)'}${s.note ? ` (${s.note})` : ''}`;
    if (s.status === 'ok') log(line);
    else console.error(line);
  }
}

// lerd's TYPO3 wiring writes its connection into the tracked settings.php.
// Point that out, and put git's version back when asked and nothing else in
// the file would be lost.
function guardSettings(checkout, config, label, restore) {
  const rel = config.settings;
  const state = git.settingsState(checkout.path, rel);
  if (state === 'lerd') {
    if (restore) {
      git.restore(checkout.path, rel);
      log(`${label}: put ${rel} back to the committed version; the connection now comes from .env`);
    } else {
      console.error(`${label}: ${rel} is tracked and lerd changed it, so it would show up in a commit. Run lerd typo3:env --restore-settings to put it back, once .env carries the connection`);
    }
  } else if (state === 'other') {
    console.error(`${label}: ${rel} is tracked and has local changes; check them before you commit (git diff ${rel})`);
  }
}

function mariadbToMysql(line) {
  return line
    .replace(/\butf8mb4_uca1400_\w+/g, 'utf8mb4_0900_ai_ci')
    .replace(/\butf8mb3_uca1400_\w+/g, 'utf8mb3_general_ci')
    .replace(/(sql_mode\s*=\s*'[^']*)/g, (m) => m.replace(/NO_AUTO_CREATE_USER,?|,NO_AUTO_CREATE_USER/g, ''));
}

async function rewriteFile(file, fn) {
  const tmp = file + '.rewrite';
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    if (!out.write(fn(line) + '\n')) await new Promise((r) => out.once('drain', r));
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  fs.renameSync(tmp, file);
}

// Replaces the checkout's lerd database with the environment's, after a
// snapshot, then writes .env and runs the after_pull commands, step by step.
async function pull(checkout, config, ctx, envName, { after = true } = {}) {
  const checkpoint = () => {
    if (cancel.cancelled()) throw new cancel.Cancelled('stopped');
  };
  const env = pickEnvironment(config, envName);
  const { service, database } = connectionFor(checkout, config, ctx);
  if (!service) throw new Error(`${checkout.site.name} uses no MySQL, MariaDB or PostgreSQL service in lerd`);
  const excludes = env.exclude_tables || config.exclude_tables;
  const commands = after ? config.after_pull : [];
  const steps = new Steps([
    ['ssh', `Connect to ${env.ssh}`],
    ['snapshot', `Snapshot ${database} as before-typo3-pull`],
    ['download', `Export on ${env.name} and download, streamed`],
    ['import', `Import into ${database} on ${service}`],
    ['env', 'Write .env'],
    ...commands.map((args, i) => [`after${i}`, `typo3 ${args.join(' ')}`]),
    ...(after && config.admin ? [['admin', `Create backend admin ${config.admin.username}`]] : []),
  ]);
  let id = 'ssh';
  const tmp = path.join(process.env.LERD_PLUGIN_DATA, 'tmp');
  const file = path.join(tmp, `${checkout.site.name}-${env.name}.sql`);
  try {
    steps.start('ssh');
    const probed = remote.probe(env);
    let mode = probed.console ? 'console' : 'dump';
    let c = null;
    let excluded = [];
    if (mode === 'dump') {
      steps.note('ssh', 'no typo3-console there; reading TYPO3\'s database settings');
      c = remote.readConnection(env);
      const engine = remote.engineOfDriver(c.driver);
      if (engine !== co.engineOf(service)) throw new Error(`the server runs ${engine}, but ${checkout.site.name} uses ${service} in lerd`);
      if (engine === 'mysql') excluded = remote.matchTables(remote.listTables(env, c), excludes);
    }
    const packNote = probed.compressor === 'none' ? 'unpacked (no gzip or zstd there)' : `packed with ${probed.compressor}`;
    steps.ok('ssh', `${mode === 'console' ? 'typo3 database:export' : `mysqldump of ${c.dbname}`}, ${packNote}`);

    checkpoint();
    id = 'snapshot';
    steps.start(id);
    lerd(['db:create', database, '-s', service], checkout.path);
    lerd(['db:snapshot', 'before-typo3-pull', '-s', service, '-d', database], checkout.path);
    steps.ok(id, 'lerd db:restore before-typo3-pull undoes the pull');

    checkpoint();
    id = 'download';
    steps.start(id);
    steps.note(id, `leaving out ${excludes.length ? excludes.join(', ') : 'nothing'}`);
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    const began = Date.now();
    const got = await remote.streamTo(env, remote.dumpCommand(env, mode, c, excludes, excluded, probed.compressor), file, (received, written) => steps.transfer(id, received, written, began));
    const size = got.written;
    if (size === 0) throw new Error('the server returned an empty dump; nothing was imported');
    if (/^mysql(-|$)/.test(service)) await rewriteFile(file, mariadbToMysql);
    if (!live() && process.stdout.isTTY) process.stdout.write('\n');
    const secs = Math.max((Date.now() - began) / 1000, 0.1);
    steps.ok(id, got.received !== size ? `${mb(size)} SQL, ${mb(got.received)} over the wire, ${mb(got.received / secs)}/s` : `${mb(size)}, ${mb(size / secs)}/s`);

    checkpoint();
    id = 'import';
    steps.start(id);
    lerd(['db:import', file, '--fresh', '-s', service, '-d', database], checkout.path);
    steps.ok(id, `${env.name} is now in ${database}`);

    checkpoint();
    id = 'env';
    steps.start(id);
    writeEnv(checkout, config, ctx);
    steps.ok(id);

    for (let i = 0; i < commands.length; i++) {
      checkpoint();
      id = `after${i}`;
      steps.start(id);
      lerd([...TYPO3, ...commands[i]], checkout.path);
      steps.ok(id);
    }
    if (after && config.admin) {
      checkpoint();
      id = 'admin';
      steps.start(id);
      steps.ok(id, createAdmin(checkout, config.admin));
    }
  } catch (e) {
    await cancel.settle();
    if (cancel.cancelled()) {
      const left = {
        ssh: 'nothing was changed',
        snapshot: 'nothing was imported',
        download: 'the export on the server was stopped and nothing was imported',
        import: `the import stopped halfway, so ${database} is incomplete: lerd db:restore before-typo3-pull brings back what was there`,
      }[id] || `${env.name} is imported; the remaining steps did not run`;
      steps.fail(id, `stopped: ${left}`);
      const err = new cancel.Cancelled(`Stopped during "${steps.label(id)}": ${left}.`);
      throw err;
    }
    steps.fail(id, e.message);
    if (id.startsWith('after') || id === 'admin') e.message += '; the database is imported, run the command again by hand';
    if (id === 'download' || id === 'import') e.message += '; lerd db:restore before-typo3-pull brings back what was there';
    throw e;
  } finally {
    fs.rmSync(file, { force: true });
  }
  console.log(`\nDone: ${env.name} is in lerd's ${service} as ${database}.`);
}

// A backend admin on the pulled database, for logging in locally. The
// password comes from the config, else TYPO3_LOCAL_ADMIN_PASSWORD in .env;
// without either, one is made up and kept there (.env is ignored by git).
// An admin that is already there is left as it is.
function createAdmin(checkout, admin) {
  let password = admin.password;
  let where = 'admin.password in the config';
  const file = path.join(checkout.path, '.env');
  if (!password) {
    where = 'TYPO3_LOCAL_ADMIN_PASSWORD in .env';
    try {
      password = dotenv.read(fs.readFileSync(file, 'utf8')).TYPO3_LOCAL_ADMIN_PASSWORD;
    } catch {}
    if (!password) {
      if (!git.safeToWrite(checkout.path, '.env')) throw new Error('admin has no password, and .env is not ignored by git to keep one in');
      // Meets TYPO3's default password policy: upper, lower, digit, special.
      password = 'Lerd-' + require('node:crypto').randomBytes(9).toString('base64url') + '-9a';
      dotenv.applyFile(file, { TYPO3_LOCAL_ADMIN_PASSWORD: password });
    }
  }
  const r = lerdOutput([...TYPO3, 'backend:createadmin', admin.username, password], checkout.path);
  const out = `${r.stdout}${r.stderr}`;
  if (r.status === 0) return `log in as ${admin.username}, password in ${where}`;
  if (/already exists|exists already/i.test(out)) return `${admin.username} is already there`;
  const why = out.split(password).join('***').trim().split('\n').slice(-3).join(' ');
  throw new Error(`typo3 backend:createadmin ${admin.username} failed${why ? `: ${why}` : ''}`);
}

// Copies the environment's user files into the checkout, folder by folder,
// never deleting anything. Stopped, what was copied stays; pulling again goes
// on where it stopped, since rsync skips what is already here.
async function pullFiles(checkout, config, envName) {
  const files = require('./files');
  const env = pickEnvironment(config, envName);
  const folders = env.files || config.files;
  const excludes = env.exclude_files || config.exclude_files;
  if (!folders.length) throw new Error(`${FILE} names no folders under files: to pull`);
  const steps = new Steps([['ssh', `Connect to ${env.ssh}`], ...folders.map((f, i) => [`files${i}`, `Copy ${f}`])]);
  let id = 'ssh';
  let copied = 0;
  try {
    steps.start(id);
    const bin = files.findRsync();
    for (const f of folders) {
      const state = files.folderGitState(checkout.path, f);
      if (state === 'not-ignored') throw new Error(`${f} is not ignored by git, so the pulled files would show up in a commit; add /${f}/ to .gitignore first`);
    }
    const remote = files.checkRemote(env, folders);
    if (!remote.rsync) throw new Error(`${env.ssh} has no rsync; it is needed on both sides`);
    steps.ok(id, remote.missing.length ? `${remote.missing.join(', ')} not on the server` : 'rsync on both sides');

    for (let i = 0; i < folders.length; i++) {
      if (cancel.cancelled()) throw new cancel.Cancelled('stopped');
      const f = folders[i];
      id = `files${i}`;
      if (!remote.present.includes(f)) {
        steps.skip(id, 'not on the server');
        if (!live()) log(`\n- ${f}: not on the server, skipped`);
        continue;
      }
      steps.start(id);
      // What git has inside the folder stays as committed.
      const kept = files.trackedIn(checkout.path, f);
      steps.note(id, `listing files on ${env.name}, leaving out ${excludes.length ? excludes.join(', ') : 'nothing'}${kept.length ? ` and ${kept.length} committed file${kept.length === 1 ? '' : 's'}` : ''}`);
      const dest = path.join(checkout.path, f);
      fs.mkdirSync(dest, { recursive: true });
      const began = Date.now();
      let lastNote = 0;
      const r = await files.transfer(bin, files.rsyncArgs(env, f, [...excludes, ...files.keepRules(kept)], dest), (p) => {
        const now = Date.now();
        if (now - lastNote < 1000) return;
        lastNote = now;
        const count = p.total ? `${p.checked} of ${p.total} checked, ` : '';
        const text = `${p.percent}% · ${count}${p.copied} copied, ${mb(p.bytes)}, ${p.rate}`;
        if (live()) steps.note(id, text);
        else if (process.stdout.isTTY) process.stdout.write(`\r  ${text}      `);
      });
      if (!live() && process.stdout.isTTY) process.stdout.write('\n');
      await cancel.settle();
      if (cancel.cancelled() || r.code === 20) throw new cancel.Cancelled('stopped');
      // 24: files vanished on the server while it ran, which is fine.
      if (r.code !== 0 && r.code !== 24) throw new Error(`rsync failed (${r.code})${r.log ? `: ${r.log.split('\n').slice(-3).join(' ')}` : ''}`);
      const n = r.last ? r.last.copied : 0;
      copied += n;
      const secs = Math.max((Date.now() - began) / 1000, 0.1);
      steps.ok(id, n ? `${n} file${n === 1 ? '' : 's'} copied, ${mb(r.last.bytes)}, ${mb(r.last.bytes / secs)}/s` : 'already up to date');
    }
  } catch (e) {
    await cancel.settle();
    if (cancel.cancelled() || e instanceof cancel.Cancelled) {
      const left = id === 'ssh' ? 'nothing was copied' : 'the files copied so far stay; pulling again goes on from there';
      steps.fail(id, `stopped: ${left}`);
      throw new cancel.Cancelled(`Stopped during "${steps.label(id)}": ${left}.`);
    }
    steps.fail(id, e.message);
    throw e;
  }
  log(`\nDone: ${copied ? `${copied} files from ${env.name}` : `nothing new on ${env.name}`} in ${folders.join(', ')}.`);
}

function needConfig(config, checkout) {
  if (!config) throw new Error(`${checkout.site.name} has no ${FILE}; see the plugin's documentation for an example`);
  return config;
}

module.exports = { context, writeEnv, pull, pullFiles, createAdmin, needConfig, mariadbToMysql };
