// Command line options: `--key value`, `--key=value` and bare `--flag`s; the
// rest is positional.
function parseArgs(argv, flags = []) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (flags.includes(key)) {
      if (eq !== -1) throw new Error(`--${key} takes no value`);
      out[key] = true;
    } else if (eq !== -1) {
      out[key] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length) {
      out[key] = argv[++i];
    } else {
      throw new Error(`--${key} needs a value`);
    }
  }
  return out;
}

// MCP tools get their arguments as JSON on stdin; every other surface on argv.
function mcpInput() {
  if (process.env.LERD_SURFACE !== 'mcp') return null;
  const raw = require('node:fs').readFileSync(0, 'utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

module.exports = { parseArgs, mcpInput };
