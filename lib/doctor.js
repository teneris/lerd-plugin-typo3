// lerd typo3:doctor: what a TYPO3 checkout needs from this machine beyond the
// project itself, checked the way the site's own PHP sees it, and fixed where
// the fix stays on this machine. Nothing here writes a file git tracks.
//
// - memory_limit: lerd's PHP has no php.ini of its own, so 128M, too little
//   for TYPO3's DI container rebuild and for image processing.
// - image processing: TYPO3 runs ImageMagick/GraphicsMagick from its
//   processor_path. Lerd's PHP image ships them in /usr/bin/; native PHP on a
//   Mac needs Homebrew's, and lerd's native PHP-FPM runs with launchd's short
//   PATH, so ImageMagick's bare `gs` for PDF and AI is not found. The fix
//   points ImageMagick's delegates.xml at Ghostscript's full path.
// - the /typo3/ nginx rule TYPO3 up to 12 needs, and settings.php changes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { lerdOutput, phpRuntime } = require('./lerd');
const nginx = require('./nginx');
const git = require('./git');
const dotenv = require('./dotenv');

// What launchd hands the native PHP-FPM, and so every command TYPO3 starts.
const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const BREW_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
// php.ini values TYPO3's install tool asks for: the least it accepts, and
// what --fix sets. lerd's PHP starts from PHP's defaults (128M, 30, 1000).
const INI = [
  { key: 'memory_limit', min: '256M', set: '512M', unset: '128M', why: 'TYPO3\'s cache rebuild and image processing need more' },
  { key: 'max_execution_time', min: '240', set: '240', unset: '30', why: 'the install tool asks for 240 seconds' },
  { key: 'max_input_vars', min: '1500', set: '1500', unset: '1000', why: 'large backend forms lose fields below 1500' },
];
const TEST_PDF = 'vendor/typo3/cms-install/Resources/Public/Images/TestInput/Test.pdf';

function bytes(v) {
  const m = /^\s*(-?\d+)\s*([kmg]?)\s*$/i.exec(String(v));
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 0) return Infinity;
  return n * { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2].toLowerCase()];
}

function php(checkout, code, args = []) {
  const r = lerdOutput(['php', '-r', code, ...args], checkout.path);
  return r.status === 0 ? r.stdout.trim() : null;
}

function isExe(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function brewFind(name, dirs = BREW_DIRS) {
  for (const d of dirs) if (isExe(path.join(d, name))) return path.join(d, name);
  return null;
}

// TYPO3's GFX settings as the project sets them: additional.php over
// settings.php, a getenv('X') ?: 'default' read from the checkout's .env.
function gfxConfig(checkoutPath, settingsRel) {
  settingsRel = settingsRel || 'config/system/settings.php';
  const dir = path.dirname(path.join(checkoutPath, settingsRel));
  let env = {};
  try {
    env = dotenv.read(fs.readFileSync(path.join(checkoutPath, '.env'), 'utf8'));
  } catch {}
  const out = { processor: 'ImageMagick', path: '', from: null, envKey: null };
  for (const file of [path.join(checkoutPath, settingsRel), path.join(dir, 'additional.php')]) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const proc = /['"]processor['"]\s*=>\s*['"]([^'"]+)['"]/.exec(text);
    if (proc) out.processor = proc[1];
    const p = /['"]processor_path['"]\s*=>\s*(?:getenv\(\s*['"]([A-Za-z0-9_]+)['"]\s*\)\s*\?:\s*)?['"]([^'"]*)['"]/.exec(text);
    if (p) {
      out.envKey = p[1] || null;
      out.path = (p[1] && env[p[1]]) || p[2];
      out.from = path.relative(checkoutPath, file) + (p[1] ? (env[p[1]] ? ` via ${p[1]} in .env` : ` (${p[1]} not set in .env)`) : '');
    }
  }
  return out;
}

// The delegates.xml ImageMagick reads, from its own CONFIGURE_PATH.
function delegatesFile(magick) {
  const r = spawnSync(magick, ['-list', 'configure'], { encoding: 'utf8' });
  const m = /^CONFIGURE_PATH\s+(.+)$/m.exec(r.stdout || '');
  for (const dir of m ? m[1].trim().split(':') : []) {
    const f = path.join(dir, 'delegates.xml');
    if (fs.existsSync(f)) return fs.realpathSync(f);
  }
  return null;
}

// A bare gs command in delegates.xml, quoted any of the ways ImageMagick writes it.
const BARE_GS = /(&quot;|&apos;|")gs\1/g;

function bareGs(text) {
  return (String(text).match(BARE_GS) || []).length;
}

function pinGs(text, gs) {
  return String(text).replace(BARE_GS, (_, q) => `${q}${gs}${q}`);
}

// The test PDF from TYPO3's install tool, rendered with launchd's PATH, as the
// native PHP-FPM would.
function renderPdf(checkout, magick) {
  const pdf = path.join(checkout.path, TEST_PDF);
  if (!fs.existsSync(pdf)) return null;
  const out = path.join(os.tmpdir(), `lerd-typo3-doctor-${process.pid}.jpg`);
  const r = spawnSync(magick, [`pdf:${pdf}[0]`, out], { encoding: 'utf8', env: { HOME: os.homedir(), PATH: LAUNCHD_PATH }, timeout: 60000 });
  try {
    fs.unlinkSync(out);
  } catch {}
  return { ok: r.status === 0, error: `${r.stderr || ''}${r.error ? r.error.message : ''}`.trim().split('\n')[0] };
}

async function checks(checkout, config, ctx = {}) {
  const items = [];
  const add = (id, label, status, note, fix = null) => items.push({ id, label, status, note, fix });
  const runtime = phpRuntime();
  add('runtime', 'PHP runtime', 'ok', runtime === 'native' ? 'native, PHP runs on this Mac' : 'container, PHP runs in lerd\'s image');

  // Read from the ini files PHP loads, as FPM reads them: the CLI forces its
  // own max_execution_time of 0 whatever they say.
  const ini = php(checkout, [
    '$keys = array_slice($argv, 1); $out = [];',
    '$files = array_filter(array_merge([php_ini_loaded_file()], array_map("trim", explode(",", (string) php_ini_scanned_files()))));',
    'foreach ($files as $f) { $a = @parse_ini_file($f, false, INI_SCANNER_RAW); if (is_array($a)) foreach ($keys as $k) if (isset($a[$k])) $out[$k] = trim($a[$k], "\\"\' "); }',
    'foreach ($keys as $k) echo $k, "=", $out[$k] ?? "", "\\n";',
  ].join(' '), INI.map((i) => i.key));
  const seen = {};
  for (const line of (ini || '').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) seen[line.slice(0, at)] = line.slice(at + 1);
  }
  for (const want of INI) {
    if (ini === null) {
      add(want.key, want.key, 'bad', `lerd php did not run in ${checkout.path}`);
      continue;
    }
    const value = seen[want.key] || want.unset;
    const n = bytes(value);
    // 0 is no limit for max_execution_time.
    const enough = n === Infinity || (want.key === 'max_execution_time' && n === 0) || n >= bytes(want.min);
    if (enough) add(want.key, want.key, 'ok', value);
    else add(want.key, want.key, 'bad', `${value}; ${want.why}`, `set ${want.key} = ${want.set} in lerd php:ini shared`);
  }

  const gfx = gfxConfig(checkout.path, config && config.settings);
  const tool = /graphics/i.test(gfx.processor) ? 'gm' : 'convert';
  let magick = null;
  if (runtime === 'native') {
    magick = brewFind('magick');
    const gs = brewFind('gs');
    const brew = brewFind('brew');
    if (!magick) add('imagemagick', 'ImageMagick', 'bad', 'not installed for native PHP', brew ? 'brew install imagemagick' : null);
    else add('imagemagick', 'ImageMagick', 'ok', path.dirname(magick) + '/');
    if (!gs) add('ghostscript', 'Ghostscript', 'bad', 'not installed; TYPO3 needs it for PDF and AI previews', brew ? 'brew install ghostscript' : null);
    else add('ghostscript', 'Ghostscript', 'ok', gs);
    if (magick && gs) {
      const file = delegatesFile(magick);
      const bare = file ? bareGs(fs.readFileSync(file, 'utf8')) : 0;
      if (!file) add('delegates', 'Ghostscript for ImageMagick', 'warn', 'ImageMagick names no delegates.xml');
      else if (bare) add('delegates', 'Ghostscript for ImageMagick', 'bad', `${file} calls gs without a path, which native PHP-FPM's PATH (${LAUNCHD_PATH}) does not find`, `use ${gs} in ${file} (again after a brew upgrade)`);
      else add('delegates', 'Ghostscript for ImageMagick', 'ok', `${path.basename(file)} uses Ghostscript's full path`);
      const pdf = renderPdf(checkout, magick);
      if (pdf) add('pdf', 'PDF preview', pdf.ok ? 'ok' : 'bad', pdf.ok ? 'TYPO3\'s test PDF renders with PHP-FPM\'s PATH' : `TYPO3's test PDF does not render: ${pdf.error || 'no output'}`);
    }
  }
  if (!gfx.path) {
    add('processor_path', 'TYPO3 processor_path', 'warn', 'not set in the project; TYPO3 then relies on PATH');
  } else {
    const bin = gfx.path.replace(/\/?$/, '/') + tool;
    const there = php(checkout, 'echo is_executable($argv[1]) ? 1 : 0;', [bin]) === '1';
    if (there) add('processor_path', 'TYPO3 processor_path', 'ok', `${gfx.path} (${gfx.from})`);
    else {
      const want = runtime === 'native' && magick ? path.dirname(magick) + '/' : '/usr/bin/';
      const how = gfx.envKey
        ? `set ${gfx.envKey}: "{{gfx_path}}" under env: in .lerd/typo3.yaml and run lerd typo3:env`
        : `make it read an environment variable, e.g. getenv('TYPO3_GFX_PROCESSOR_PATH') ?: '${gfx.path}', then set TYPO3_GFX_PROCESSOR_PATH: "{{gfx_path}}" in .lerd/typo3.yaml`;
      add('processor_path', 'TYPO3 processor_path', 'bad', `${gfx.path} (${gfx.from}) has no ${tool}; this machine's is in ${want}. ${how}`);
    }
  }

  if (nginx.needsBackend(checkout.path)) {
    if (nginx.hasBackend(checkout)) add('backend', 'Backend URL /typo3/', 'ok', 'nginx sends it to typo3/index.php');
    else add('backend', 'Backend URL /typo3/', 'bad', 'TYPO3 up to 12 needs its own entry point; lerd\'s nginx answers 404', 'add the /typo3/ rule to the local nginx override');
  }

  if (nginx.hasCsp(checkout)) add('csp', 'fileadmin Content-Security-Policy', 'ok', 'nginx sends the one TYPO3\'s fileadmin/.htaccess would');
  else add('csp', 'fileadmin Content-Security-Policy', 'bad', 'nginx sends none for user uploads; TYPO3\'s fileadmin/.htaccess only works with Apache', 'add it to the local nginx override');

  if (config && config.solr && Object.keys(config.solr.cores).length) {
    const s = await require('./solr').check(checkout, config, ctx);
    const names = Object.keys(config.solr.cores);
    if (!s.up) add('solr', 'Solr cores', 'bad', `${s.service} does not answer on 127.0.0.1:${s.conn.hostPort}: ${s.error}`, 'lerd typo3:solr');
    else if (s.missing.length) add('solr', 'Solr cores', 'bad', `${s.missing.join(', ')} missing in ${s.service}`, 'lerd typo3:solr');
    else add('solr', 'Solr cores', 'ok', `${names.join(', ')} in ${s.service}, reached by TYPO3 on ${s.conn.host}:${s.conn.port}`);
  }

  const rel = (config && config.settings) || 'config/system/settings.php';
  const st = git.settingsState(checkout.path, rel);
  if (st === 'lerd') add('settings', rel, 'warn', 'lerd wrote the database into it; lerd typo3:env --restore-settings puts it back');
  else if (st === 'other') add('settings', rel, 'warn', `has local changes, e.g. from the install tool; check git diff ${rel} before a commit`);
  else if (st === 'clean') add('settings', rel, 'ok', 'as committed');
  return items;
}

// The directory TYPO3's processor_path should name on this machine.
function gfxPath() {
  if (phpRuntime() === 'native') {
    const magick = brewFind('magick');
    if (magick) return path.dirname(magick) + '/';
  }
  return '/usr/bin/';
}

function brew(args, log) {
  const b = brewFind('brew');
  if (!b) throw new Error('Homebrew is not installed');
  log(`$ brew ${args.join(' ')}`);
  const r = spawnSync(b, args, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' } });
  if (r.status !== 0) throw new Error(`brew ${args.join(' ')} failed`);
}

function setIni(values) {
  const r = spawnSync(process.env.LERD_BIN, ['php:ini', 'shared'], {
    encoding: 'utf8',
    env: { ...process.env, EDITOR: path.join(__dirname, '..', 'bin', 'ini-editor'), VISUAL: '', LERD_TYPO3_INI_SET: JSON.stringify(values) },
  });
  if (r.status !== 0) throw new Error(`lerd php:ini shared failed: ${`${r.stderr}${r.stdout}`.trim()}`);
}

// Sets key = value in php.ini text, replacing an active line or adding one.
function iniSet(text, key, value) {
  const line = `${key} = ${value}`;
  const re = new RegExp(`^[ \\t]*${key.replace(/[.]/g, '\\.')}[ \\t]*=.*$`, 'm');
  if (re.test(text)) return text.replace(re, line);
  return (text && !text.endsWith('\n') ? text + '\n' : text) + line + '\n';
}

// Fixes what checks found and the user's machine can fix; returns what it did.
async function fix(checkout, config, ctx = {}, log = console.log) {
  const done = [];
  let found = await checks(checkout, config, ctx);
  const step = (id, what, fn) => {
    if (!found.some((i) => i.id === id && i.status === 'bad' && i.fix)) return;
    try {
      fn();
      done.push(what);
      log(`✓ ${what}`);
    } catch (e) {
      log(`✗ ${what}: ${e.message}`);
    }
  };
  step('imagemagick', 'installed ImageMagick', () => brew(['install', 'imagemagick'], log));
  step('ghostscript', 'installed Ghostscript', () => brew(['install', 'ghostscript'], log));
  // With both installed, the delegates check has something to look at.
  if (done.length) found = await checks(checkout, config, ctx);
  step('delegates', 'pointed ImageMagick at Ghostscript\'s full path', () => {
    const gs = brewFind('gs');
    const file = delegatesFile(brewFind('magick'));
    const text = fs.readFileSync(file, 'utf8');
    const backup = file + '.lerd-typo3.bak';
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, text);
    // Homebrew keeps its Cellar files read-only; the mode goes back afterwards.
    const mode = fs.statSync(file).mode & 0o777;
    fs.chmodSync(file, mode | 0o200);
    try {
      fs.writeFileSync(file, pinGs(text, gs));
    } finally {
      fs.chmodSync(file, mode);
    }
  });
  const low = INI.filter((w) => found.some((i) => i.id === w.key && i.status === 'bad' && i.fix));
  if (low.length) {
    const what = `set ${low.map((w) => `${w.key} = ${w.set}`).join(', ')} for every PHP version`;
    try {
      setIni(Object.fromEntries(low.map((w) => [w.key, w.set])));
      done.push(what);
      log(`✓ ${what}`);
    } catch (e) {
      log(`✗ ${what}: ${e.message}`);
    }
  }
  step('backend', 'added the /typo3/ rule to the local nginx override', () => nginx.ensure(checkout, config && config.vite));
  if (found.some((i) => i.id === 'solr' && i.status === 'bad')) {
    try {
      await require('./solr').setup(checkout, config, ctx, log);
      done.push('set up the Solr cores');
      log('✓ set up the Solr cores');
    } catch (e) {
      log(`✗ set up the Solr cores: ${e.message}`);
    }
  }
  step('csp', 'added the fileadmin Content-Security-Policy to the local nginx override', () => nginx.ensure(checkout, config && config.vite));
  return done;
}

module.exports = { checks, fix, gfxPath, gfxConfig, bareGs, pinGs, iniSet, bytes, INI, LAUNCHD_PATH };
