// The plugin's rules in lerd's own per-site nginx override (custom.d), which is
// local to this machine and never committed. They go in through
// `lerd nginx edit`, so lerd checks them with nginx -t, keeps a backup and
// reloads. Only the plugin's marked blocks are ever touched.
//
// - vite: lerd serves Vite's dev server under /@lerd-vite/ on the checkout's
//   own domain, and TYPO3's vite_asset_collector drops a path from the dev
//   server's address, so vite.<domain> is mapped onto lerd's prefix.
// - backend: TYPO3 up to 12 has its own backend entry point, typo3/index.php,
//   which Apache reaches through TYPO3's .htaccess. lerd's vhost hands every
//   missing path to /index.php, the frontend, so /typo3/login answers 404.
// - csp: the Content-Security-Policy TYPO3's fileadmin/.htaccess sends for
//   user uploads, which nginx never reads; the install tool checks for it.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const markers = (what) => [`# lerd-typo3: ${what} (start)`, `# lerd-typo3: ${what} (end)`];
const [START, END] = markers('vite dev server');
const [BACKEND_START, BACKEND_END] = markers('typo3 backend');
const [CSP_START, CSP_END] = markers('fileadmin csp');
const CSP = "default-src 'self'; script-src 'none'; style-src 'none'; object-src 'none';";
// Strict rules keep Safari from showing PDF documents, as in TYPO3's .htaccess.
const CSP_PDF = "default-src 'self' 'unsafe-inline'; script-src 'none'; object-src 'self'; plugin-types application/pdf;";

function block(subdomain = 'vite') {
  return [
    START,
    `# ${subdomain}.<this domain> is Vite's dev server, served by lerd under /@lerd-vite/.`,
    `if ($host ~ ^${subdomain.replace(/\./g, '\\.')}\\.) {`,
    '    rewrite ^/(?!@lerd-vite/)(.*)$ /@lerd-vite/$1 last;',
    '}',
    END,
  ].join('\n');
}

function backendBlock() {
  return [
    BACKEND_START,
    '# TYPO3 up to 12: the backend has its own entry point, as in TYPO3\'s .htaccess.',
    'location = /typo3 {',
    '    absolute_redirect off;',
    '    return 301 /typo3/$is_args$args;',
    '}',
    'location /typo3/ {',
    '    absolute_redirect off;',
    '    try_files $uri /typo3/index.php$is_args$args;',
    '}',
    BACKEND_END,
  ].join('\n');
}

function cspBlock(dir = 'fileadmin') {
  return [
    CSP_START,
    `# User uploads get the Content-Security-Policy of TYPO3's ${dir}/.htaccess.`,
    `location /${dir}/ {`,
    '    try_files $uri $uri/ /index.php?$query_string;',
    `    add_header Content-Security-Policy "${CSP}" always;`,
    '    location ~ \\.pdf$ {',
    `        add_header Content-Security-Policy "${CSP_PDF}" always;`,
    '    }',
    '}',
    CSP_END,
  ].join('\n');
}

// The block's markers, from its first and last line.
function ends(wanted) {
  const lines = wanted.split('\n');
  return [lines[0], lines[lines.length - 1]];
}

// The override with the block put in, or replaced, and everything else kept.
function merge(text, wanted) {
  const [start, end] = ends(wanted);
  const src = String(text || '');
  const i = src.indexOf(start);
  const j = src.indexOf(end);
  if (i !== -1 && j > i) return src.slice(0, i) + wanted + src.slice(j + end.length);
  return (src.trim() ? src.replace(/\n*$/, '\n\n') : '') + wanted + '\n';
}

function mergeAll(text, blocks) {
  return blocks.reduce(merge, text);
}

// The override without the plugin's own blocks, to see what the user wrote.
function withoutOwn(text) {
  return String(text || '').replace(/# lerd-typo3: ([^\n]+) \(start\)[\s\S]*?# lerd-typo3: \1 \(end\)/g, '');
}

// Whether the checkout runs TYPO3 with its own backend entry point (up to 12).
function needsBackend(checkoutPath) {
  let web = 'public';
  try {
    const extra = JSON.parse(fs.readFileSync(path.join(checkoutPath, 'composer.json'), 'utf8')).extra || {};
    web = (extra['typo3/cms'] || {})['web-dir'] || web;
  } catch {}
  return fs.existsSync(path.join(checkoutPath, web, 'typo3', 'index.php'));
}

// A /typo3/ location the user wrote themselves is left to them: a second one
// would fail nginx -t.
function ownBackend(text) {
  return /location\s+(\^~\s+)?\/typo3\/?\s*\{/.test(withoutOwn(text));
}

// A Content-Security-Policy the user set themselves is left to them.
function ownCsp(text) {
  return /Content-Security-Policy/i.test(withoutOwn(text));
}

function where(checkout) {
  const args = [checkout.site.name];
  if (checkout.worktree) args.push('--branch', checkout.worktree.git_branch || checkout.branch);
  return args;
}

function current(checkout) {
  const r = spawnSync(process.env.LERD_BIN, ['nginx', 'show', ...where(checkout)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`lerd nginx show failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

function has(checkout, subdomain) {
  try {
    return current(checkout).includes(block(subdomain));
  } catch {
    return false;
  }
}

// Whether /typo3/ reaches the backend: not needed, the plugin's block, or the user's own.
function hasBackend(checkout) {
  if (!needsBackend(checkout.path)) return true;
  try {
    const text = current(checkout);
    return text.includes(backendBlock()) || ownBackend(text);
  } catch {
    return false;
  }
}

function hasCsp(checkout) {
  try {
    const text = current(checkout);
    return text.includes(cspBlock()) || ownCsp(text);
  } catch {
    return false;
  }
}

// The blocks this checkout should have: the backend one when TYPO3 needs it
// and the user has none, the Vite one when asked for.
function wantedFor(checkout, text, vite) {
  const blocks = [];
  if (needsBackend(checkout.path) && !ownBackend(text)) blocks.push(backendBlock());
  if (!ownCsp(text)) blocks.push(cspBlock());
  if (vite) blocks.push(block(vite.subdomain));
  return blocks;
}

// Puts the blocks into the checkout's override unless they are there already.
// Returns the ones it added.
function ensure(checkout, vite) {
  const text = current(checkout);
  const missing = wantedFor(checkout, text, vite).filter((b) => !text.includes(b));
  if (!missing.length) return [];
  const r = spawnSync(process.env.LERD_BIN, ['nginx', 'edit', ...where(checkout)], {
    encoding: 'utf8',
    env: { ...process.env, EDITOR: path.join(__dirname, '..', 'bin', 'nginx-editor'), VISUAL: '', LERD_TYPO3_NGINX_BLOCKS: JSON.stringify(missing) },
  });
  if (r.status !== 0) throw new Error(`lerd nginx edit failed: ${`${r.stderr}${r.stdout}`.trim()}`);
  return missing.map((b) => (b.startsWith(BACKEND_START) ? 'backend' : b.startsWith(CSP_START) ? 'csp' : 'vite'));
}

module.exports = { START, END, BACKEND_START, BACKEND_END, CSP_START, block, backendBlock, cspBlock, ownCsp, hasCsp, merge, mergeAll, needsBackend, ownBackend, wantedFor, has, hasBackend, ensure };
