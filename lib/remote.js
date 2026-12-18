// Talking to a server over SSH: finding out how to dump its TYPO3 database and
// streaming the dump down. Nothing here writes on the server.
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

// One shell word, quoted for the server's POSIX shell.
function sh(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// BatchMode keeps ssh from waiting on a prompt nobody can answer from the
// dashboard or an assistant: a key in the agent, or one without a passphrase,
// has to do it. ssh's own compression is off: the dump is packed on the server
// with a fast compressor instead, which costs far less time than ssh's zlib.
function sshArgs(env) {
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'Compression=no'];
  if (env.port) args.push('-p', env.port);
  args.push('--', env.ssh);
  return args;
}

function run(env, command, input) {
  const r = spawnSync('ssh', [...sshArgs(env), command], { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}

function inProject(env, command) {
  return `cd ${sh(env.path)} && ${command}`;
}

// One round trip that tells how a pull will go: whether typo3-console brings
// `database:export` (with table excludes and the server's own connection
// settings), and which compressor the server has to pack the dump with.
function probe(env) {
  const command = inProject(env, `${sh(env.php)} ${sh(env.console)} list --raw 2>/dev/null; echo "__LERD_PACK__ $(command -v zstd || command -v pigz || command -v gzip || echo none)"`);
  const r = run(env, command);
  if (r.status === 255) throw new Error(`ssh to ${env.ssh} failed: ${r.stderr.trim() || 'no answer'}`);
  const m = /__LERD_PACK__ (\S+)/.exec(r.stdout);
  if (!m) throw new Error(`${env.path} on ${env.ssh} is not reachable: ${r.stderr.trim() || 'cd failed'}`);
  const pack = m[1].split('/').pop();
  return { console: /^database:export\s/m.test(r.stdout), compressor: pickCompressor(pack) };
}

// zstd only when this Node can unpack it; gzip, packed by pigz on all cores
// when the server has it, is the fallback every server and Node can do.
function pickCompressor(available) {
  const zlib = require('node:zlib');
  if (available === 'zstd' && typeof zlib.createZstdDecompress === 'function') return 'zstd';
  if (available === 'zstd' || available === 'pigz' || available === 'gzip') return available === 'pigz' ? 'pigz' : 'gzip';
  return 'none';
}

const PACK = { zstd: 'zstd -3 -T0 -q -c', pigz: 'pigz -1 -c', gzip: 'gzip -1 -c' };

// A failing dump inside a pipe would otherwise look like a short, valid one;
// it says so on stderr, which the download checks.
const FAILED = '__LERD_DUMP_FAILED__';
function packed(command, compressor) {
  if (!PACK[compressor]) return command;
  return `{ ${command} || echo ${FAILED} >&2; } | ${PACK[compressor]}`;
}

function hasConsoleExport(env) {
  return probe(env).console;
}

// Boots just enough of TYPO3 on the server to read the merged system
// configuration, settings.php (or LocalConfiguration.php) plus additional.php
// with the .env behind it, and prints the default connection after a marker.
const READ_CONNECTION_PHP = `<?php
$root = getcwd();
$classLoader = require $root . '/vendor/autoload.php';
\\TYPO3\\CMS\\Core\\Core\\SystemEnvironmentBuilder::run(0, \\TYPO3\\CMS\\Core\\Core\\SystemEnvironmentBuilder::REQUESTTYPE_CLI);
$cm = new \\TYPO3\\CMS\\Core\\Configuration\\ConfigurationManager();
$GLOBALS['TYPO3_CONF_VARS'] = $cm->getMergedLocalConfiguration();
$additional = $cm->getAdditionalConfigurationFileLocation();
if (is_file($additional)) {
    require $additional;
}
$c = $GLOBALS['TYPO3_CONF_VARS']['DB']['Connections']['Default'] ?? [];
$keep = array_flip(['driver', 'host', 'port', 'dbname', 'user', 'password', 'unix_socket']);
echo "\\n__LERD_TYPO3__" . json_encode(array_intersect_key($c, $keep)) . "\\n";
`;

function readConnection(env) {
  const r = run(env, inProject(env, sh(env.php)), READ_CONNECTION_PHP);
  if (r.status === 255) throw new Error(`ssh to ${env.ssh} failed: ${r.stderr.trim() || 'no answer'}`);
  const m = /__LERD_TYPO3__(\{.*\})\s*$/m.exec(r.stdout);
  if (r.status !== 0 || !m) {
    const why = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ');
    throw new Error(`could not read TYPO3's database settings on ${env.ssh}${why ? `: ${why}` : ''}`);
  }
  const c = JSON.parse(m[1]);
  if (!c.dbname) throw new Error(`TYPO3 on ${env.ssh} has no DB.Connections.Default.dbname`);
  return c;
}

function engineOfDriver(driver) {
  if (/pgsql/i.test(driver || '')) return 'postgres';
  if (/sqlite/i.test(driver || '')) return 'sqlite';
  return 'mysql';
}

// A command line is readable by every user on a shared host, so the password
// never goes in one: the server reads it from the first line of its input.
function passwordInput(c) {
  const pw = c.password == null ? '' : String(c.password);
  if (/[\r\n]/.test(pw)) throw new Error('a database password with a line break cannot be passed safely');
  return pw + '\n';
}

function mysqlConn(c) {
  const parts = [];
  if (c.unix_socket) parts.push(`--socket=${sh(c.unix_socket)}`);
  else {
    parts.push(`-h ${sh(c.host || '127.0.0.1')}`);
    if (c.port) parts.push(`-P ${sh(c.port)}`);
  }
  if (c.user) parts.push(`-u ${sh(c.user)}`);
  return parts.join(' ');
}

function listTables(env, c) {
  const engine = engineOfDriver(c.driver);
  let command;
  if (engine === 'mysql') {
    command = `IFS= read -r MYSQL_PWD; export MYSQL_PWD; bin=$(command -v mysql || command -v mariadb) || { echo 'no mysql client on the server' >&2; exit 127; }; "$bin" ${mysqlConn(c)} -N -B -e 'SHOW TABLES' ${sh(c.dbname)}`;
  } else if (engine === 'postgres') {
    command = `IFS= read -r PGPASSWORD; export PGPASSWORD; psql -h ${sh(c.host || '127.0.0.1')} -p ${sh(c.port || 5432)} -U ${sh(c.user || 'postgres')} -At -c "select tablename from pg_tables where schemaname = current_schema()" -d ${sh(c.dbname)}`;
  } else {
    throw new Error('the server uses SQLite; pulling it is not supported');
  }
  const r = run(env, command, passwordInput(c));
  if (r.status !== 0) throw new Error(`listing the tables on ${env.ssh} failed: ${r.stderr.trim()}`);
  return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

function globToRegExp(glob) {
  return new RegExp('^' + glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
}

function matchTables(tables, patterns) {
  const res = patterns.map(globToRegExp);
  return tables.filter((t) => res.some((re) => re.test(t)));
}

// The command that dumps the server's database to stdout.
function dumpCommand(env, mode, c, excludes, excludedTables, compressor = 'none') {
  const d = rawDump(env, mode, c, excludes, excludedTables);
  return { command: packed(d.command, compressor), input: d.input, compressor };
}

function rawDump(env, mode, c, excludes, excludedTables) {
  if (mode === 'console') {
    const ex = excludes.map((e) => `-e ${sh(e)}`).join(' ');
    return { command: inProject(env, `${sh(env.php)} ${sh(env.console)} database:export ${ex}`.trim()), input: undefined };
  }
  const engine = engineOfDriver(c.driver);
  if (engine === 'mysql') {
    const conn = mysqlConn(c);
    const db = sh(c.dbname);
    const ignore = excludedTables.map((t) => `--ignore-table=${sh(`${c.dbname}.${t}`)}`).join(' ');
    // The excluded tables still come down as empty tables, so TYPO3 finds them.
    const structure = excludedTables.length ? ` && "$bin" ${conn} --no-data --no-tablespaces --skip-triggers ${db} ${excludedTables.map(sh).join(' ')}` : '';
    return {
      command: `IFS= read -r MYSQL_PWD; export MYSQL_PWD; bin=$(command -v mysqldump || command -v mariadb-dump) || { echo 'no mysqldump on the server' >&2; exit 127; }; "$bin" ${conn} --single-transaction --routines --triggers --no-tablespaces ${ignore} ${db}${structure}`,
      input: passwordInput(c),
    };
  }
  const ex = excludes.map((e) => `--exclude-table-data=${sh(e)}`).join(' ');
  return {
    command: `IFS= read -r PGPASSWORD; export PGPASSWORD; pg_dump -h ${sh(c.host || '127.0.0.1')} -p ${sh(c.port || 5432)} -U ${sh(c.user || 'postgres')} --no-owner --no-privileges ${ex} -d ${sh(c.dbname)}`,
    input: passwordInput(c),
  };
}

// Streams a remote command's output into a file, unpacking on the way,
// readable only by this user. onBytes gets (bytes received, bytes written).
function streamTo(env, { command, input, compressor = 'none' }, file, onBytes) {
  const zlib = require('node:zlib');
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file, { mode: 0o600 });
    const child = spawn('ssh', [...sshArgs(env), command], { stdio: ['pipe', 'pipe', 'pipe'] });
    // Closing the connection ends the export on the server: its next write
    // fails, so mysqldump stops there.
    const forget = require('./cancel').onCancel(() => child.kill('SIGTERM'));
    let stderr = '';
    let failed = false;
    let received = 0;
    let written = 0;
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.includes(FAILED)) failed = true;
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    const unpack = compressor === 'zstd' ? zlib.createZstdDecompress() : compressor === 'gzip' || compressor === 'pigz' ? zlib.createGunzip() : null;
    child.stdout.on('data', (d) => {
      received += d.length;
      if (!unpack) written = received;
      if (onBytes) onBytes(received, written);
    });
    let unpackError = null;
    if (unpack) {
      unpack.on('data', (d) => (written += d.length));
      unpack.on('error', (e) => {
        unpackError = e;
        child.kill();
        if (code !== null) done();
      });
      child.stdout.pipe(unpack).pipe(out);
    } else {
      child.stdout.pipe(out);
    }
    child.on('error', reject);
    // A command that never reads its input closes the pipe; that is fine.
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
    let code = null;
    let finished = false;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      forget();
      const why = stderr.replace(FAILED, '').trim().split('\n').slice(-3).join(' ');
      if (code !== 0 || failed) {
        if (unpack) unpack.destroy();
        out.destroy();
      }
      if (code !== 0 || failed) reject(new Error(`the dump on ${env.ssh} failed${why ? `: ${why}` : ''}`));
      else if (unpackError) reject(new Error(`the download was cut off or damaged: ${unpackError.message}`));
      else resolve({ received, written });
    };
    out.on('finish', () => {
      finished = true;
      if (code !== null) done();
    });
    out.on('error', (e) => {
      unpackError = unpackError || e;
      if (code !== null) done();
    });
    // A failed or stopped export is final at once; a good one once the file is written.
    child.on('close', (c) => {
      code = c;
      if (finished || unpackError || c !== 0 || failed) done();
    });
  });
}

module.exports = { sh, sshArgs, probe, pickCompressor, packed, FAILED, hasConsoleExport, readConnection, listTables, matchTables, globToRegExp, dumpCommand, streamTo, engineOfDriver, READ_CONNECTION_PHP };
