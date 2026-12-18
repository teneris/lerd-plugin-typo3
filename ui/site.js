// The TYPO3 tab: the project's environments as cards, a pull into this
// checkout's database, each checkout's URL and .env values, and snapshots to
// restore. Every value from the API is set as text, never as markup.
const $ = (id) => document.getElementById(id);
const ctx = lerd.context;
let state = null;
let current = null; // the selected environment's name
const health = {}; // environment name -> { state, console, error }
let busyNow = false;

function q() {
  return 'site=' + encodeURIComponent(ctx.site) + '&branch=' + encodeURIComponent(ctx.branch || '');
}

async function api(path, body, extra = '') {
  const text = await lerd.api(path + '?' + q() + extra, body ? { method: 'POST', body: JSON.stringify(body) } : {});
  return JSON.parse(text);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function pill(text, kind) {
  return el('span', { class: 'lerd-pill' + (kind ? ' ' + kind : ''), text });
}

function confirmDialog(title, text, yes) {
  return new Promise((resolve) => {
    const d = $('confirm');
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    const done = (v) => {
      d.close();
      $('confirm-yes').onclick = $('confirm-no').onclick = d.oncancel = null;
      resolve(v);
    };
    $('confirm-yes').onclick = () => done(true);
    $('confirm-no').onclick = () => done(false);
    d.oncancel = () => done(false);
    d.showModal();
  });
}

function showLog(title, res) {
  $('log-box').hidden = false;
  $('log-title').textContent = title + (res.ok ? ' done' : ' failed');
  $('log').textContent = res.log || (res.ok ? 'Done.' : 'Failed without output.');
  $('log-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function busy(on, label) {
  busyNow = on;
  for (const b of document.querySelectorAll('#main button')) b.disabled = on;
  if (on) {
    $('log-box').hidden = false;
    $('log-title').textContent = label;
    $('log').textContent = 'Running, this can take a few minutes...';
  } else renderDb();
}

// ---- environments ----

function envByName(name) {
  return state && state.environments.find((e) => e.name === name);
}

function healthLabel(h) {
  if (h.state === 'ok') return h.console ? 'Connected · typo3-console' : 'Connected · mysqldump';
  return { bad: 'Unreachable', busy: 'Checking' }[h.state] || 'Not checked';
}

function renderEnvs() {
  const cards = state.environments.map((env) => {
    const h = health[env.name] || {};
    return el('div', {
      class: 'lerd-card env', role: 'button', tabindex: '0', 'aria-current': String(env.name === current),
      onclick: () => select(env.name), onkeydown: (e) => e.key === 'Enter' && select(env.name),
    },
    el('span', { class: 'tile' }, icon('server')),
    el('span', { class: 'meta' },
      el('span', { class: 'name' }, el('span', { text: env.name }), env.default ? pill('default') : null),
      el('span', { class: 'host lerd-mono lerd-muted', title: `${env.ssh}:${env.path}`, text: env.ssh }),
      el('span', { class: 'dot ' + (h.state || ''), title: h.error || '', text: healthLabel(h) })),
    el('button', { class: 'gear', title: `${env.name} details`, 'aria-label': `${env.name} details`, onclick: (e) => { e.stopPropagation(); openEnv(env.name); } }, icon('gear')));
  });
  cards.push(el('button', { class: 'lerd-card env add', onclick: () => openEnv(null) }, icon('plus'), 'Add environment'));
  $('envs').replaceChildren(...cards);
}

function select(name) {
  if (current === name) return;
  current = name;
  renderEnvs();
  renderDb();
  if (!health[name]) check(name);
}

async function check(name) {
  health[name] = { state: 'busy' };
  renderEnvs();
  try {
    health[name] = await api('check', null, '&check=' + encodeURIComponent(name));
  } catch (e) {
    health[name] = { state: 'bad', error: e.message };
  }
  renderEnvs();
  renderEnvDetail();
}

// ---- environment details ----

let editing = null; // the name being edited, or '' for a new one

function renderEnvDetail() {
  if (editing === null || !$('env-dialog').open) return;
  const env = envByName(editing);
  const box = $('env-detail');
  if (!env) return box.replaceChildren();
  const h = health[env.name] || {};
  const rows = [
    ['Status', el('span', { class: 'dot ' + (h.state || ''), text: healthLabel(h) })],
    ['Dump with', h.state === 'ok' ? el('span', { text: h.console ? 'typo3 database:export' : 'mysqldump, with TYPO3\'s own connection settings' }) : el('span', { class: 'lerd-muted', text: 'unknown until connected' })],
    ['Packed with', h.state === 'ok' ? el('span', { text: h.compressor === 'none' ? 'nothing, the server has no gzip or zstd' : h.compressor }) : el('span', { class: 'lerd-muted', text: 'unknown until connected' })],
    ['Left out', el('span', { class: 'lerd-mono', text: (env.exclude_tables || state.exclude_tables).join(', ') || 'nothing' })],
  ];
  if (h.error) rows.push(['Error', el('span', { class: 'lerd-mono', text: h.error })]);
  box.replaceChildren(...rows.flatMap(([k, v]) => [el('span', { class: 'lerd-muted', text: k }), v]));
}

function openEnv(name) {
  const env = name ? envByName(name) : null;
  editing = name || '';
  $('env-dialog-title').textContent = env ? env.name : 'Add environment';
  $('f-name').value = env ? env.name : '';
  $('f-ssh').value = env ? env.ssh : '';
  $('f-port').value = env ? env.port : '';
  $('f-path').value = env ? env.path : '';
  $('f-php').value = env && env.php !== 'php' ? env.php : '';
  $('f-console').value = env && env.console !== 'vendor/bin/typo3' ? env.console : '';
  $('f-default').checked = env ? !!env.is_default : !state.environments.length;
  $('env-remove').hidden = !env;
  $('env-test').hidden = !env;
  $('env-error').textContent = '';
  $('env-dialog').showModal();
  renderEnvDetail();
  if (env && !health[env.name]) check(env.name);
}

async function saveEnv() {
  const name = $('f-name').value.trim();
  const res = await api('run', {
    action: 'save-env',
    old: editing || null,
    name,
    default: $('f-default').checked,
    fields: { ssh: $('f-ssh').value.trim(), port: $('f-port').value.trim(), path: $('f-path').value.trim(), php: $('f-php').value.trim(), console: $('f-console').value.trim() },
  });
  if (!res.ok) return ($('env-error').textContent = res.log);
  if (editing && editing !== name) delete health[editing];
  delete health[name];
  $('env-dialog').close();
  current = name;
  await load();
  check(name);
}

async function removeEnv() {
  const name = editing;
  $('env-dialog').close();
  const ok = await confirmDialog(`Remove ${name}?`, `${name} is taken out of ${state.config_file}. Nothing changes on the server.`, 'Remove');
  if (!ok) return;
  const res = await api('run', { action: 'remove-env', name });
  if (!res.ok) return showLog(`Remove ${name}`, res);
  delete health[name];
  if (current === name) current = null;
  await load();
}

$('env-save').addEventListener('click', () => saveEnv().catch((e) => ($('env-error').textContent = e.message)));
$('env-cancel').addEventListener('click', () => $('env-dialog').close());
$('env-remove').addEventListener('click', () => removeEnv());
$('env-test').addEventListener('click', () => editing && check(editing));
$('env-dialog').addEventListener('close', () => { editing = null; });

// ---- the whole config ----

function textEditor(title, text) {
  $('editor-title').textContent = title;
  $('editor-text').value = text;
  $('editor').showModal();
  return new Promise((resolve) => {
    const done = (v) => {
      $('editor').close();
      $('editor-save').onclick = $('editor-cancel').onclick = $('editor').oncancel = null;
      resolve(v);
    };
    $('editor-save').onclick = () => done($('editor-text').value);
    $('editor-cancel').onclick = () => done(null);
    $('editor').oncancel = () => done(null);
  });
}

async function editConfig() {
  let text;
  try {
    text = await lerd.edit({ path: state.config_file, content: state.config_text, label: 'Environments, excluded tables, .env keys and after_pull commands of this TYPO3 project' });
  } catch {
    text = await textEditor(state.config_file, state.config_text);
  }
  if (text === null || text === undefined || (state.configured && text === state.config_text)) return;
  const res = await api('run', { action: 'save-config', content: text });
  showLog(`Save ${state.config_file}`, res);
  await load();
}

$('edit-config').addEventListener('click', () => editConfig());
$('create-config').addEventListener('click', () => editConfig());
$('recheck').addEventListener('click', () => state.environments.forEach((e) => check(e.name)));

// ---- database ----

function renderDb() {
  if (!state || !state.configured) return;
  const env = envByName(current);
  const here = state.checkouts.find((c) => c.current);
  $('db-title').textContent = state.service
    ? `${state.database} ⇐ ${env ? env.name : 'pick an environment'}`
    : 'No database service';
  $('db-sub').textContent = !state.service
    ? 'This site uses no MySQL, MariaDB or PostgreSQL service in lerd.'
    : `${env ? `${env.ssh}:${env.path} · ` : ''}into ${state.service}` +
      (here && here.branch && !here.isolated ? ' · the database the main checkout shares' : '');
  const excl = (env && env.exclude_tables) || state.exclude_tables;
  $('excl-label').textContent = env && env.exclude_tables ? `Left out on ${env.name}:` : 'Left out:';
  $('excl-list').textContent = excl.length ? excl.join(', ') : 'nothing';
  $('excl-edit').disabled = busyNow;
  const afterSteps = state.after_pull.map((a) => 'typo3 ' + a).concat(state.admin ? [`admin ${state.admin}`] : []);
  $('after-list').textContent = afterSteps.length ? afterSteps.join(', ') : 'nothing (after_pull is empty)';
  $('after').disabled = busyNow || !afterSteps.length;
  $('pull').disabled = busyNow || !env || !state.service;
  renderFiles();
}

// ---- files ----

const TYPO3_FILES = ['public/fileadmin'];
const TYPO3_FILE_EXCLUDES = ['_processed_/', '_temp_/'];

function renderFiles() {
  if (!state || !state.configured) return;
  const env = envByName(current);
  const folders = (env && env.files) || state.files;
  const excl = (env && env.exclude_files) || state.exclude_files;
  $('files-title').textContent = `${folders.length ? folders.join(', ') : 'No folders'} ⇐ ${env ? env.name : 'pick an environment'}`;
  $('files-sub').textContent = `${env ? `${env.ssh}:${env.path} · ` : ''}into this checkout with rsync; nothing is deleted, here or on the server`;
  $('files-excl-label').textContent = env && env.exclude_files ? `Left out on ${env.name}:` : 'Left out:';
  $('files-excl').textContent = excl.length ? excl.join(', ') : 'nothing';
  const unsafe = folders.filter((f) => (state.files_git || {})[f] === 'not-ignored');
  const tracked = folders.filter((f) => (state.files_git || {})[f] === 'tracked-inside');
  const warn = unsafe.length
    ? `${unsafe.join(', ')} is not ignored by git, so pulled files would show up in a commit; add it to .gitignore`
    : tracked.length ? `${tracked.join(', ')} has committed files, which a pull leaves as they are` : '';
  $('files-warn').hidden = !warn;
  $('files-warn').replaceChildren(warn ? pill(warn, unsafe.length ? 'bad' : '') : '');
  $('files-edit').disabled = busyNow;
  $('pull-files').disabled = busyNow || !env || !folders.length || unsafe.length > 0;
}

function openFiles() {
  $('files-text').value = state.files.join('\n');
  $('files-excl-text').value = state.exclude_files.join('\n');
  $('files-error').textContent = '';
  $('files-dialog').showModal();
}

async function saveFiles() {
  const lines = (id) => $(id).value.split(/\n+/).map((t) => t.trim()).filter(Boolean);
  const res = await api('run', { action: 'save-files', files: lines('files-text'), exclude_files: lines('files-excl-text') });
  if (!res.ok) return ($('files-error').textContent = res.log);
  $('files-dialog').close();
  await load();
}

$('files-edit').addEventListener('click', () => openFiles());
$('files-cancel').addEventListener('click', () => $('files-dialog').close());
$('files-defaults').addEventListener('click', () => {
  $('files-text').value = TYPO3_FILES.join('\n');
  $('files-excl-text').value = TYPO3_FILE_EXCLUDES.join('\n');
});
$('files-save').addEventListener('click', () => saveFiles().catch((e) => ($('files-error').textContent = e.message)));

$('pull-files').addEventListener('click', async () => {
  const env = current;
  const folders = (envByName(env) && envByName(env).files) || state.files;
  const ok = await confirmDialog(`Pull files from ${env}?`, `${folders.join(', ')} from ${env} are copied into this checkout. Files that differ are overwritten here; nothing is deleted, here or on the server. A second pull copies only what changed.`, 'Pull files');
  if (!ok) return;
  try {
    await livePull('live?' + q() + '&what=files&env=' + encodeURIComponent(env), `Files from ${env}`, true);
  } catch {
    act(`Files from ${env}`, { action: 'pull-files', env });
  }
});

$('pull').addEventListener('click', async () => {
  const env = current;
  const ok = await confirmDialog(`Pull the ${env} database?`, `${state.database} in lerd is replaced with ${env}'s database. A before-typo3-pull snapshot is taken first, which the snapshots below can restore.`, 'Pull database');
  if (!ok) return;
  const after = $('after').checked;
  try {
    await livePull('live?' + q() + '&env=' + encodeURIComponent(env) + '&after=' + (after ? '1' : '0'), `Pull from ${env}`, true);
  } catch {
    // A lerd without terminals for plugin pages: one call, the output at the end.
    act(`Pull from ${env}`, { action: 'pull', env, after });
  }
});

// ---- excluded tables ----

const TYPO3_EXCLUDES = ['cache_*', 'cf_*', 'be_sessions', 'fe_sessions', 'index_*', 'sys_file_processedfile', 'sys_history', 'sys_lockedrecords', 'sys_log', 'tx_extensionmanager_*'];

function openExcludes() {
  const env = envByName(current);
  $('excl-env').textContent = env ? env.name : '';
  $('excl-own').parentElement.hidden = !env;
  $('excl-own').checked = !!(env && env.exclude_tables);
  $('excl-text').value = ((env && env.exclude_tables) || state.exclude_tables).join('\n');
  $('excl-error').textContent = '';
  $('excl-dialog').showModal();
}

async function saveExcludes() {
  const tables = $('excl-text').value.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
  const env = envByName(current);
  let res;
  if (env && ($('excl-own').checked || env.exclude_tables)) {
    // The environment's own list, or dropping it to follow the project's again.
    const own = $('excl-own').checked;
    res = await api('run', { action: 'save-env', old: env.name, name: env.name, default: !!env.is_default, fields: { ssh: env.ssh, port: env.port, path: env.path, php: env.php === 'php' ? '' : env.php, console: env.console === 'vendor/bin/typo3' ? '' : env.console, exclude_tables: own ? tables : null } });
    if (res.ok && !own) res = await api('run', { action: 'save-excludes', tables });
  } else {
    res = await api('run', { action: 'save-excludes', tables });
  }
  if (!res.ok) return ($('excl-error').textContent = res.log);
  $('excl-dialog').close();
  await load();
}

$('excl-edit').addEventListener('click', () => openExcludes());
$('excl-cancel').addEventListener('click', () => $('excl-dialog').close());
$('excl-defaults').addEventListener('click', () => ($('excl-text').value = TYPO3_EXCLUDES.join('\n')));
$('excl-save').addEventListener('click', () => saveExcludes().catch((e) => ($('excl-error').textContent = e.message)));

// ---- live progress ----

let livePort = null;
let hangUp = null;

// Stop types Ctrl+C into the pull's terminal, so the pull stops its step,
// ends the export on the server and says what it left behind. If it has not
// ended a few seconds later, the terminal is closed, which lerd follows by
// ending everything the pull started.
$('stop').addEventListener('click', async () => {
  const running = steps.find((x) => x.state === 'run');
  const during = running && running.id === 'import'
    ? 'The import is running: stopping it leaves the database half imported, and the before-typo3-pull snapshot below brings back what was there.'
    : running && running.id.startsWith('files')
      ? 'The files copied so far stay; pulling again goes on from there.'
      : 'Nothing that was not finished yet is imported.';
  const ok = await confirmDialog('Stop the pull?', during, 'Stop');
  if (!ok || !livePort) return;
  $('stop').disabled = true;
  setProgress('stopping', 'warn');
  livePort.postMessage('\x03');
  hangUp = setTimeout(() => livePort && livePort.postMessage({ type: 'close' }), 8000);
});

const STATE_MARK = { pending: '○', ok: '✓', fail: '✗', skip: '–', run: '' };
let steps = [];

function renderSteps() {
  $('steps').replaceChildren(...steps.map((s) => el('div', { class: 'lerd-row item step', 'data-state': s.state },
    el('span', { class: 'state', text: STATE_MARK[s.state] }),
    el('span', { class: 'meta' },
      el('span', { class: 'title', text: s.label }),
      s.note ? el('span', { class: 'sub lerd-muted', text: s.note }) : null))));
}

function setProgress(text, kind) {
  $('progress-state').replaceChildren(text ? pill(text, kind) : '');
}

// Lines from the terminal: markers drive the step list, the rest is output.
function onLine(line) {
  const m = /^##typo3:([a-z]+):?(.*)$/.exec(line);
  if (!m) {
    if (line.trim()) $('raw').textContent += line + '\n';
    return;
  }
  const [, kind, rest] = m;
  if (kind === 'plan') {
    try {
      steps = JSON.parse(rest).map(([id, label]) => ({ id, label, state: 'pending', note: '' }));
    } catch {}
  } else if (kind === 'step') {
    const [id, st, ...text] = rest.split(':');
    const s = steps.find((x) => x.id === id);
    if (!s) return;
    const note = text.join(':');
    if (st === 'note') s.note = note;
    else {
      s.state = st;
      if (st === 'run') s.label = note || s.label;
      else s.note = note || s.note;
    }
  } else if (kind === 'done') {
    const [st, ...why] = rest.split(':');
    $('stop').hidden = true;
    for (const x of steps) if (x.state === 'pending' || x.state === 'run') x.state = st === 'ok' ? x.state : 'skip';
    if (st === 'ok') setProgress('done', 'ok');
    else if (st === 'cancel') setProgress('stopped', 'warn');
    else {
      setProgress('failed', 'bad');
      if (why.length) $('raw').textContent += why.join(':') + '\n';
      $('raw-box').open = true;
    }
  }
  renderSteps();
}

// Opens the pull behind lerd's pseudo terminal and follows it. Rejects only
// when this lerd cannot open one, so the caller can fall back.
async function livePull(path, title, fresh) {
  const port = await lerd.terminal(path, { cols: 200, rows: 50 });
  busy(true, title);
  $('log-box').hidden = true;
  $('progress-box').hidden = false;
  $('progress-title').textContent = title;
  if (fresh) {
    steps = [];
    $('raw').textContent = '';
    $('raw-box').open = false;
  }
  setProgress('running', 'accent');
  renderSteps();
  $('progress-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const decoder = new TextDecoder();
  let buf = '';
  let nudged = false;
  livePort = port;
  $('stop').hidden = false;
  $('stop').disabled = false;
  await new Promise((resolve) => {
    port.onmessage = (e) => {
      const msg = e.data;
      if (msg && typeof msg.byteLength === 'number') {
        buf += decoder.decode(msg, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        // Strip terminal colours, and keep what a carriage return left on screen.
        for (const raw of lines) onLine(raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\r').pop());
      } else if (msg && msg.type === 'session' && !nudged) {
        // A keystroke marks the run as the user's, so lerd keeps it going
        // when this tab closes; reopening the tab picks it up again.
        nudged = true;
        port.postMessage('\r');
      } else if (msg && msg.type === 'close') {
        if (buf) onLine(buf);
        resolve();
      }
    };
    port.start && port.start();
  });
  livePort = null;
  clearTimeout(hangUp);
  $('stop').hidden = true;
  if (!$('progress-state').textContent || $('progress-state').textContent === 'stopping') setProgress('ended', 'warn');
  busy(false);
  $('log-box').hidden = true;
  await load();
}

// A pull still running from before this tab was opened.
async function resume() {
  try {
    const runs = JSON.parse(await lerd.api('live?' + q()));
    const last = Array.isArray(runs) && runs[runs.length - 1];
    if (last && last.id) await livePull('live?' + q() + '&session=' + encodeURIComponent(last.id), 'Pull still running', true);
  } catch {}
}

// ---- checkouts ----

function renderCheckouts() {
  $('settings-file').textContent = state.settings_file;
  $('checkouts').replaceChildren(...state.checkouts.map((c) => {
    const pills = [];
    if (c.current) pills.push(pill('this tab', 'accent'));
    if (c.isolated) pills.push(pill('own database', 'ok'));
    if (c.error) pills.push(pill('config error', 'bad'));
    else if (!c.env_safe) pills.push(pill('.env not ignored by git', 'bad'));
    else if (!c.env_file) pills.push(pill('no .env yet', 'warn'));
    const off = (c.sites || []).filter((s) => s.status !== 'ok').length;
    if (off) pills.push(pill(`${off} site base${off === 1 ? '' : 's'} off`, 'bad'));
    if (c.settings === 'lerd') pills.push(pill('settings.php changed by lerd', 'warn'));
    if (c.settings === 'other') pills.push(pill('settings.php has local changes', 'warn'));
    const lines = Object.entries(c.env).map(([k, v]) => `${k}=${v}`).join('\n');
    return el('div', { class: 'lerd-row item' },
      el('span', { class: 'tile' }, icon('branch')),
      el('span', { class: 'meta' },
        el('span', { class: 'title', text: c.branch || 'main' }),
        el('a', { class: 'sub lerd-mono', href: c.url, target: '_blank', rel: 'noopener', text: c.url }),
        el('span', { class: 'sub lerd-muted' }, 'database ', el('span', { class: 'lerd-mono', text: c.database })),
        ...(c.sites || []).map((s) => el('span', { class: 'sub site-row' },
          el('span', { class: 'lerd-muted', text: `site ${s.id} →` }),
          s.url ? el('span', { class: 'lerd-mono', text: s.url }) : null,
          pill(s.status === 'ok' ? 'ok' : s.status === 'warn' ? 'other checkout' : 'wrong', s.status === 'ok' ? 'ok' : s.status === 'warn' ? 'warn' : 'bad'),
          s.note ? el('span', { class: 'lerd-muted', text: s.note }) : null,
          s.from ? el('span', { class: 'lerd-muted', title: s.file || '', text: `(${s.from})` }) : null)),
        c.vite ? el('span', { class: 'sub site-row' },
          el('span', { class: 'lerd-muted', text: 'vite →' }),
          el('span', { class: 'lerd-mono', text: c.vite.url }),
          pill(c.vite.status === 'ok' ? 'ready' : c.vite.status === 'warn' ? 'dev server off' : 'not ready', c.vite.status === 'ok' ? 'ok' : c.vite.status === 'warn' ? 'warn' : 'bad'),
          ...c.vite.items.filter((i) => i.status !== 'ok').map((i) => el('span', { class: 'lerd-muted', text: i.note }))) : null,
        c.error ? el('span', { class: 'sub lerd-muted', text: c.error }) : null,
        lines ? el('details', { class: 'sub' }, el('summary', { text: `.env: ${Object.keys(c.env).length} keys` }), el('pre', { class: 'lerd-mono', text: lines })) : null),
      el('span', { class: 'pills' }, ...pills));
  }));
}

// ---- TYPO3 commands ----

const CMD_CONFIRM = { upgrade: 'Upgrade wizards change the database. A snapshot first (lerd db:snapshot) lets you go back.' };

for (const b of document.querySelectorAll('[data-cmd]')) {
  b.addEventListener('click', async () => {
    const cmd = b.dataset.cmd;
    if (CMD_CONFIRM[cmd] && !(await confirmDialog(`${b.textContent}?`, CMD_CONFIRM[cmd], b.textContent))) return;
    act(b.textContent, { action: 'console', command: cmd });
  });
}

$('solr').addEventListener('click', () => act('Set up Solr cores', { action: 'solr' }));
$('doctor').addEventListener('click', () => act('Check setup', { action: 'doctor' }));
$('doctor-fix').addEventListener('click', async () => {
  if (!(await confirmDialog('Fix setup?', 'Installs ImageMagick and Ghostscript with Homebrew when native PHP lacks them, points ImageMagick at Ghostscript\'s full path, raises memory_limit, max_execution_time and max_input_vars in lerd php:ini shared and adds the /typo3/ and fileadmin CSP nginx rules. Nothing committed is touched.', 'Fix setup'))) return;
  act('Fix setup', { action: 'doctor', fix: true });
});

$('write-env').addEventListener('click', () => act('Write .env', { action: 'env', all: true, restore_settings: $('restore-settings').checked }));

// ---- snapshots ----

function renderSnapshots() {
  $('snap-db').textContent = state.database || '';
  const rows = state.snapshots.slice().reverse().map((s) => el('div', { class: 'lerd-row item' },
    el('span', { class: 'tile' }, icon('history')),
    el('span', { class: 'meta' },
      el('span', { class: 'title lerd-mono', text: s.name }),
      el('span', { class: 'sub lerd-muted', text: [s.created, s.size].filter(Boolean).join(' · ') })),
    el('button', { text: 'Restore', onclick: () => restore(s.name) })));
  if (!rows.length) rows.push(el('div', { class: 'lerd-row lerd-muted', text: state.snapshot_error || 'No snapshots yet. A pull takes one first.' }));
  $('snapshots').replaceChildren(...rows);
}

async function restore(name) {
  const ok = await confirmDialog(`Restore ${name}?`, `${state.database} in lerd is replaced with this snapshot.`, 'Restore');
  if (ok) act(`Restore ${name}`, { action: 'restore', name });
}

// ---- loading ----

function render() {
  if (!state.configured) {
    $('main').hidden = true;
    $('empty').hidden = false;
    $('empty-text').textContent = `This project has no ${state.config_file} yet. Create it from the example, fill in your servers and .env keys, and commit it.`;
    $('create-config').hidden = false;
    return;
  }
  $('empty').hidden = true;
  $('main').hidden = false;
  if (!envByName(current)) current = (state.environments.find((e) => e.default) || state.environments[0] || {}).name || null;
  renderEnvs();
  renderDb();
  renderCheckouts();
  renderSnapshots();
  const here = state.checkouts.find((c) => c.current);
  $('cmd-where').textContent = here && here.branch ? here.branch : 'main';
}

async function load() {
  try {
    state = await api('state');
    render();
  } catch (e) {
    $('main').hidden = true;
    $('empty').hidden = false;
    $('create-config').hidden = true;
    $('empty-text').textContent = e.message;
  }
}

async function act(label, body) {
  busy(true, label);
  let res;
  try {
    res = await api('run', body);
  } catch (e) {
    res = { ok: false, log: e.message };
  }
  busy(false);
  await load();
  showLog(label, res);
}

load().then(() => {
  if (current) check(current);
  resume();
});
