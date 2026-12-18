// The local nginx rule that serves Vite's dev server on vite.<checkout domain>:
// lerd serves it under /@lerd-vite/ on the checkout's own domain, and TYPO3's
// vite_asset_collector drops a path from the dev server's address, so a
// subdomain without a path is mapped onto lerd's prefix inside nginx. It goes
// into lerd's own per-site override (custom.d), which is local to this machine
// and never committed, through `lerd nginx edit`, so lerd checks it with
// nginx -t, keeps a backup and reloads. Only the marked block is ever touched.
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const START = '# lerd-typo3: vite dev server (start)';
const END = '# lerd-typo3: vite dev server (end)';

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

// The override with the block put in, or replaced, and everything else kept.
function merge(text, wanted) {
  const src = String(text || '');
  const i = src.indexOf(START);
  const j = src.indexOf(END);
  if (i !== -1 && j > i) return src.slice(0, i) + wanted + src.slice(j + END.length);
  return (src.trim() ? src.replace(/\n*$/, '\n\n') : '') + wanted + '\n';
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

// Puts the block into the checkout's override unless it is there already.
function ensure(checkout, subdomain) {
  const wanted = block(subdomain);
  if (current(checkout).includes(wanted)) return false;
  const r = spawnSync(process.env.LERD_BIN, ['nginx', 'edit', ...where(checkout)], {
    encoding: 'utf8',
    env: { ...process.env, EDITOR: path.join(__dirname, '..', 'bin', 'nginx-editor'), VISUAL: '', LERD_TYPO3_NGINX_BLOCK: wanted },
  });
  if (r.status !== 0) throw new Error(`lerd nginx edit failed: ${`${r.stderr}${r.stdout}`.trim()}`);
  return true;
}

module.exports = { START, END, block, merge, has, ensure };
