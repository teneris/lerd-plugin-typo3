// Whether a checkout is ready for Vite's dev server under lerd. lerd runs Vite
// as a host worker and serves it on the checkout's own domain under
// /@lerd-vite/ (HTTPS and the HMR websocket included); TYPO3's
// vite_asset_collector has to point there, be on, and keep that path.
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('./dotenv');
const co = require('./checkout');
const nginx = () => require('./nginx');

const BASE = '@lerd-vite/';
const EXT = path.join('vendor', 'praetorius', 'vite-asset-collector');

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// A worker in .lerd.yaml that starts Vite: a custom_workers entry whose
// command runs vite or the package's dev script.
function hasWorker(lerdYaml) {
  if (!lerdYaml) return false;
  const block = /^custom_workers:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m.exec(lerdYaml);
  return !!block && /^\s+command:\s*["']?(?:npx\s+)?(?:vite\b|npm run dev\b|pnpm (?:run )?dev\b|yarn (?:run )?dev\b|bun run dev\b)/m.test(block[1]);
}

// With vite: in .lerd/typo3.yaml the dev server is on vite.<domain>, through
// the plugin's nginx rule; without, on lerd's own /@lerd-vite/ path, which
// needs vite_asset_collector patched to keep it.
function check(checkout, config = {}) {
  const dir = checkout.path;
  if (!fs.existsSync(path.join(dir, EXT)) && !fs.existsSync(path.join(checkout.site.path, EXT))) return null;
  const sub = config.vite ? config.vite.subdomain : null;
  const url = sub ? co.placeholders(checkout, '', {}, '', config.vite).vite_url : co.checkoutUrl(checkout) + BASE;
  const env = dotenv.read(read(path.join(dir, '.env')) || '');
  const items = [];
  const lerdYaml = read(path.join(dir, '.lerd.yaml')) || read(path.join(checkout.site.path, '.lerd.yaml'));
  items.push(hasWorker(lerdYaml)
    ? { name: 'worker', status: 'ok', note: 'vite worker in .lerd.yaml' }
    : { name: 'worker', status: 'bad', note: 'no vite worker under custom_workers in .lerd.yaml' });
  const server = env.TYPO3_VITE_DEV_SERVER || '';
  items.push(server.replace(/\/+$/, '') === url.replace(/\/+$/, '')
    ? { name: 'env', status: 'ok', note: `TYPO3_VITE_DEV_SERVER is ${url}` }
    : { name: 'env', status: 'bad', note: `TYPO3_VITE_DEV_SERVER is ${server || 'not set'}, should be ${url}` });
  const context = env.TYPO3_CONTEXT || 'Production';
  items.push(/^Development\b/.test(context)
    ? { name: 'context', status: 'ok', note: `TYPO3_CONTEXT ${context} turns the dev server on` }
    : { name: 'context', status: 'warn', note: `TYPO3_CONTEXT ${context}: vite_asset_collector serves the built assets, not the dev server` });
  if (sub) {
    items.push(nginx().has(checkout, sub)
      ? { name: 'nginx', status: 'ok', note: `nginx serves ${sub}.${checkout.domain}` }
      : { name: 'nginx', status: 'bad', note: `no nginx rule for ${sub}.${checkout.domain} yet; Write .env adds it` });
  }
  const service = sub ? null : read(path.join(dir, EXT, 'Classes', 'Service', 'ViteService.php'));
  if (service !== null) {
    items.push(/withPath\('@vite\/client'\)/.test(service)
      ? { name: 'patch', status: 'bad', note: 'vite_asset_collector drops the /@lerd-vite/ path; set vite: true in .lerd/typo3.yaml' }
      : { name: 'patch', status: 'ok', note: 'vite_asset_collector keeps the dev server path' });
  }
  const worst = items.some((i) => i.status === 'bad') ? 'bad' : items.some((i) => i.status === 'warn') ? 'warn' : 'ok';
  return { url, status: worst, items };
}

module.exports = { check, hasWorker, BASE };
