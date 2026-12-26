// `npm run dev`: the whole chat without Docker. The Qualys and Falcon servers need uv (https://docs.astral.sh/uv).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

if (!existsSync('.env')) {
  console.error('Falta o arquivo .env nesta pasta. Copie o seu, ou preencha uma cópia do .env.example.');
  process.exit(1);
}
const env = parseEnv(readFileSync('.env', 'utf8'));
const pick = (...names) => Object.fromEntries(names.map((name) => [name, env[name] ?? '']));

const children = [];
function start(name, command, args, extra, required) {
  const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...extra } });
  children.push(child);
  child.on('error', (error) => console.error(`${name}: ${error.message}`));
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`${name} parou (código ${code}).`);
    if (required) stop(1);
  });
}

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const { pid, exitCode } of children) {
    if (!pid || exitCode !== null) continue;
    // uvx runs the server as a child of its own, which a plain kill would leave behind on Windows.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', pid, '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid);
  }
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const urls = {};
if (spawnSync('uvx', ['--version']).status === 0) {
  // Same versions and read-only settings as docker-compose.yml.
  start('Qualys', 'uvx', ['qualys-cli-mcp@1.0.0', '--transport', 'streamable-http', '--host', '127.0.0.1', '--port', '8765'], {
    ...pick('QUALYS_USERNAME', 'QUALYS_PASSWORD'),
    QUALYS_MCP_DENY_WRITE: '1',
    QUALYS_MCP_ALLOWED_MODULES: 'vm,pc,pm,etm,was,asset,tc,ca,cs,csam,fim,edr,doctor',
    QUALYS_MCP_MAX_RESPONSE: '150000',
  });
  start('Falcon', 'uvx', ['falcon-mcp@0.20.2', '--transport', 'streamable-http', '--host', '127.0.0.1', '--port', '8000'], {
    ...pick('FALCON_CLIENT_ID', 'FALCON_CLIENT_SECRET', 'FALCON_BASE_URL'),
    FALCON_MCP_READ_ONLY: 'true',
    FALCON_MCP_MODULES: env.FALCON_MCP_MODULES || 'detections,hosts,spotlight,discover,intel',
  });
  urls.MCP_URL = 'http://127.0.0.1:8765/mcp';
  urls.FALCON_MCP_URL = 'http://127.0.0.1:8000/mcp';
} else {
  console.warn('Aviso: uv não encontrado, então Qualys e Falcon ficam desligados. Instale com: winget install astral-sh.uv');
}

// The dev screen is plain HTTP, and a COOKIE_SECURE cookie would never come back over it.
start('Chat', process.execPath, ['server/index.js'], { ...env, ...urls, COOKIE_SECURE: '' }, true);
start('Tela', process.execPath, ['node_modules/vite/bin/vite.js', '--host'], {}, true);
