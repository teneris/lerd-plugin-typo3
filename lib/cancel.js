// Stopping a pull: Ctrl+C in a terminal, the tab's Stop button (which types
// Ctrl+C into the pull's terminal) or lerd hanging up. The running step's
// child processes get the signal too; this records it so the pull can tidy up
// and say what state it left behind. A second signal exits at once.
let flag = false;
let signals = 0;
const hooks = new Set();

function install() {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      if (++signals > 1) process.exit(130);
      flag = true;
      for (const h of hooks) {
        try {
          h();
        } catch {}
      }
    });
  }
}

function cancelled() {
  return flag;
}

// Runs fn on cancel; returns a function that forgets it.
function onCancel(fn) {
  hooks.add(fn);
  return () => hooks.delete(fn);
}

// A signal sent while a synchronous child ran is handled on the next turn.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 100));
}

// A child that a stop's signal ended counts as the stop.
function noteChildSignal(signal) {
  if (['SIGINT', 'SIGTERM', 'SIGHUP'].includes(signal)) flag = true;
}

class Cancelled extends Error {}

module.exports = { install, cancelled, onCancel, settle, noteChildSignal, Cancelled };
