// Starts the API server and the Vite dev server together.
import { spawn } from 'node:child_process';

const procs = [
  ['server', 'npm', ['run', 'dev', '-w', '@hearth/server'], '\x1b[33m'],
  ['web', 'npm', ['run', 'dev', '-w', '@hearth/web', '--', '--clearScreen', 'false'], '\x1b[36m'],
];
const children = procs.map(([name, cmd, args, color]) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const out = (d) => process.stdout.write(d.toString().split('\n').filter(Boolean).map((l) => `${color}${name.padEnd(6)}\x1b[0m ${l}\n`).join(''));
  p.stdout.on('data', out); p.stderr.on('data', out);
  p.on('exit', (code) => { console.log(`${name} exited (${code})`); shutdown(); });
  return p;
});
let down = false;
function shutdown() { if (down) return; down = true; for (const c of children) c.kill('SIGTERM'); setTimeout(() => process.exit(0), 300); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
console.log('\n  Open http://localhost:5173 once both are up.\n');
