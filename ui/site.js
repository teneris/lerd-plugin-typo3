// The TYPO3 tab: pull a server's database, see each checkout's URL and .env
// values, and restore a snapshot. Every value from the API is set as text.
const $ = (id) => document.getElementById(id);
const ctx = lerd.context;
let state = null;
let busyNow = false;

function q() {
  return 'site=' + encodeURIComponent(ctx.site) + '&branch=' + encodeURIComponent(ctx.branch || '');
}

async function api(path, body) {
  const text = await lerd.api(path + '?' + q(), body ? { method: 'POST', body: JSON.stringify(body) } : {});
  return JSON.parse(text);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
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
      $('confirm-yes').onclick = $('confirm-no').onclick = null;
      resolve(v);
    };
    $('confirm-yes').onclick = () => done(true);
    $('confirm-no').onclick = () => done(false);
    d.addEventListener('cancel', () => done(false), { once: true });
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
  for (const b of document.querySelectorAll('button')) if (!b.closest('dialog')) b.disabled = on;
  if (on) {
    $('log-box').hidden = false;
    $('log-title').textContent = label;
    $('log').textContent = 'Running, this can take a few minutes...';
  }
}

function renderEnvInfo() {
  const env = state.environments.find((e) => e.name === $('env').value);
  $('env-info').textContent = env ? `${env.ssh}:${env.path}` : '';
}

function render() {
  if (!state.configured) {
    $('main').hidden = true;
    $('empty').hidden = false;
    $('empty').textContent = 'This project has no .lerd/typo3.yaml yet. Add one with its servers and .env keys, as the plugin\'s Documentation tab shows, then reload this tab.';
    return;
  }
  $('empty').hidden = true;
  $('main').hidden = false;

  const select = $('env');
  const before = select.value;
  select.replaceChildren(...state.environments.map((e) => el('option', { value: e.name, text: e.name + (e.default ? ' (default)' : '') })));
  const pick = state.environments.find((e) => e.name === before) || state.environments.find((e) => e.default) || state.environments[0];
  if (pick) select.value = pick.name;
  $('pull').disabled = busyNow || !state.environments.length || !state.service;
  renderEnvInfo();
  $('after-list').textContent = state.after_pull.length ? state.after_pull.map((a) => 'typo3 ' + a).join(', ') : 'nothing (after_pull is empty)';
  $('after').disabled = !state.after_pull.length;
  $('excludes').textContent = state.exclude_tables.join(', ') || 'nothing';
  const here = state.checkouts.find((c) => c.current);
  $('target').textContent = state.service
    ? `Into ${state.database} on ${state.service}` + (here && here.branch && !here.isolated ? ', the database the main checkout shares' : '')
    : 'This site uses no MySQL, MariaDB or PostgreSQL service in lerd.';
  $('settings-file').textContent = state.settings_file;

  $('checkouts').replaceChildren(...state.checkouts.map((c) => {
    const envCell = el('td');
    if (c.error) envCell.append(pill('config error', 'bad'), el('div', { class: 'lerd-muted', text: c.error }));
    else {
      if (!c.env_safe) envCell.append(pill('.env not ignored by git', 'bad'), ' ');
      else if (!c.env_file) envCell.append(pill('no .env yet', 'warn'), ' ');
      if (c.settings === 'lerd') envCell.append(pill('settings.php changed by lerd', 'warn'), ' ');
      if (c.settings === 'other') envCell.append(pill('settings.php has local changes', 'warn'), ' ');
      const lines = Object.entries(c.env).map(([k, v]) => `${k}=${v}`).join('\n');
      if (lines) envCell.append(el('details', {}, el('summary', { text: `${Object.keys(c.env).length} keys` }), el('pre', { class: 'lerd-mono', text: lines })));
    }
    const link = el('a', { href: c.url, target: '_blank', rel: 'noopener', class: 'lerd-mono', text: c.url });
    return el('tr', {},
      el('td', {}, el('span', { text: c.branch || 'main' }), c.current ? ' ' : null, c.current ? pill('this tab', 'accent') : null),
      el('td', {}, link),
      el('td', {}, el('span', { class: 'lerd-mono', text: c.database }), c.isolated ? ' ' : null, c.isolated ? pill('own', 'ok') : null),
      envCell);
  }));

  $('snap-db').textContent = state.database || '';
  const rows = state.snapshots.slice().reverse().map((s) => el('tr', {},
    el('td', { class: 'lerd-mono', text: s.name }),
    el('td', { text: s.created }),
    el('td', { text: s.size }),
    el('td', { class: 'actions' }, el('button', { text: 'Restore', onclick: () => restore(s.name) }))));
  if (!rows.length) rows.push(el('tr', {}, el('td', { colspan: '4', class: 'lerd-muted', text: state.snapshot_error || 'No snapshots yet. A pull takes one first.' })));
  $('snapshots').replaceChildren(...rows);
}

async function load() {
  try {
    state = await api('state');
    render();
  } catch (e) {
    $('main').hidden = true;
    $('empty').hidden = false;
    $('empty').textContent = e.message;
  }
}

async function act(label, body) {
  busy(true, label);
  try {
    showLog(label, await api('run', body));
  } catch (e) {
    showLog(label, { ok: false, log: e.message });
  } finally {
    busy(false);
    await load();
  }
}

$('env').addEventListener('change', renderEnvInfo);

$('pull').addEventListener('click', async () => {
  const env = $('env').value;
  const ok = await confirmDialog(`Pull the ${env} database?`, `${state.database} in lerd is replaced with ${env}'s database. A before-typo3-pull snapshot is taken first, which the list below can restore.`, 'Pull database');
  if (ok) act(`Pull from ${env}`, { action: 'pull', env, after: $('after').checked });
});

$('write-env').addEventListener('click', () => act('Write .env', { action: 'env', all: true, restore_settings: $('restore-settings').checked }));

async function restore(name) {
  const ok = await confirmDialog(`Restore ${name}?`, `${state.database} in lerd is replaced with this snapshot.`, 'Restore');
  if (ok) act(`Restore ${name}`, { action: 'restore', name });
}

load();
