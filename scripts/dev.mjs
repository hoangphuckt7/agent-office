import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const cmd = isWin ? 'pnpm.cmd' : 'pnpm';

const server = spawn(cmd, ['dev:server'], { stdio: 'inherit', shell: isWin });
const web = spawn(cmd, ['dev:web'], { stdio: 'inherit', shell: isWin });

function shutdown() {
  server.kill();
  web.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
