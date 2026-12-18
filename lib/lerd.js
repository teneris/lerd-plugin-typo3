// What lerd hands every plugin process: its API, with the token, and its CLI.
const { spawnSync } = require('node:child_process');

async function api(path) {
  const res = await fetch(process.env.LERD_API_URL + path, {
    headers: { 'X-Lerd-Plugin-Token': process.env.LERD_API_TOKEN },
  });
  if (!res.ok) throw new Error(`lerd API ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

// Runs a lerd command in a checkout, its output going to ours so the terminal
// or the dashboard's run modal shows lerd's own progress lines.
function lerd(args, cwd) {
  const r = spawnSync(process.env.LERD_BIN, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.error) throw r.error;
  if (r.signal) require('./cancel').noteChildSignal(r.signal);
  if (r.status !== 0) throw new Error(`lerd ${args.join(' ')} failed`);
}

// The same, with its output captured instead.
function lerdOutput(args, cwd) {
  const r = spawnSync(process.env.LERD_BIN, args, { cwd, encoding: 'utf8' });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// macOS can run PHP on the host ("native"), where services are reached on
// 127.0.0.1 and their published ports; otherwise PHP runs in lerd's containers
// and reaches them by container name.
function phpRuntime() {
  if (process.platform !== 'darwin') return 'container';
  const r = lerdOutput(['php:runtime']);
  return /\bnative\b/i.test(r.stdout) ? 'native' : 'container';
}

// `lerd php` arguments that start TYPO3's console. Rebuilding its DI container
// after a flush takes more than PHP's default 128M, and lerd's PHP has no
// php.ini of its own unless one is set up, so a flush would die silently.
const TYPO3 = ['php', '-d', 'memory_limit=-1', 'vendor/bin/typo3'];

module.exports = { api, lerd, lerdOutput, phpRuntime, TYPO3 };
