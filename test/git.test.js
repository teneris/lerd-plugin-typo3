const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../lib/git');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerd-typo3-'));
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  run('init', '-q');
  run('config', 'user.email', 't@example.com');
  run('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'config/system'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '/.env\n');
  fs.writeFileSync(path.join(dir, 'config/system/settings.php'), "<?php return ['DB' => 'db'];\n");
  run('add', '.');
  run('commit', '-qm', 'init');
  return dir;
}

test('only ignored, untracked files are safe to write', () => {
  const dir = repo();
  assert.equal(git.safeToWrite(dir, '.env'), true);
  assert.equal(git.safeToWrite(dir, '.env.local'), false);
  assert.equal(git.safeToWrite(dir, 'config/system/settings.php'), false);
});

test('settings.php changed by lerd alone can be put back; other changes are left', () => {
  const dir = repo();
  const rel = 'config/system/settings.php';
  const file = path.join(dir, rel);
  assert.equal(git.settingsState(dir, rel), 'clean');
  fs.copyFileSync(file, file + '.before_lerd');
  fs.writeFileSync(file, "<?php return ['DB' => 'lerd'];\n");
  assert.equal(git.settingsState(dir, rel), 'lerd');
  git.restore(dir, rel);
  assert.equal(git.settingsState(dir, rel), 'clean');
  fs.writeFileSync(file + '.before_lerd', "<?php return ['DB' => 'mine'];\n");
  fs.writeFileSync(file, "<?php return ['DB' => 'lerd'];\n");
  assert.equal(git.settingsState(dir, rel), 'other');
});
