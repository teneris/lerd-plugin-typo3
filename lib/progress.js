// Steps of a pull, told to whoever watches: a terminal gets readable lines,
// the TYPO3 tab (LERD_TYPO3_LIVE=1) gets marker lines it turns into a list.
const live = () => process.env.LERD_TYPO3_LIVE === '1';

function marker(...parts) {
  process.stdout.write(`##typo3:${parts.map((p) => String(p).replace(/[\r\n]+/g, ' ')).join(':')}\n`);
}

function mb(bytes) {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

class Steps {
  constructor(plan) {
    // plan: [[id, label], ...], announced up front so the tab can list them.
    this.plan = plan;
    this.started = {};
    if (live()) marker('plan', JSON.stringify(plan));
  }

  start(id, label) {
    this.started[id] = Date.now();
    const text = label || (this.plan.find((p) => p[0] === id) || [])[1] || id;
    if (live()) marker('step', id, 'run', text);
    else console.log(`\n→ ${text}`);
  }

  note(id, text) {
    if (live()) marker('step', id, 'note', text);
    else console.log(`  ${text}`);
  }

  ok(id, text = '') {
    const secs = ((Date.now() - (this.started[id] || Date.now())) / 1000).toFixed(1);
    if (live()) marker('step', id, 'ok', text ? `${text} · ${secs}s` : `${secs}s`);
    else console.log(`✓ ${text || 'done'} (${secs}s)`);
  }

  skip(id, text) {
    if (live()) marker('step', id, 'skip', text);
  }

  fail(id, text) {
    if (live()) marker('step', id, 'fail', text);
  }

  // Bytes so far, at most once a second.
  bytes(id, n) {
    const now = Date.now();
    if (this.lastBytes && now - this.lastBytes < 1000) return;
    this.lastBytes = now;
    if (live()) marker('step', id, 'note', `${mb(n)} so far`);
    else if (process.stdout.isTTY) process.stdout.write(`\r  ${mb(n)} so far   `);
  }
}

module.exports = { Steps, mb, live };
