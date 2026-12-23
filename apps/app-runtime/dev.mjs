import { spawn } from 'node:child_process';

// A direct pnpm session can also run the authenticated web app. Pass only
// runtime configuration to the process serving the separate site.
const keys = ['AMATE_APP_ORIGIN', 'AMATE_APP_HOSTS', 'AMATE_APP_LOCAL', 'AMATE_APP_BIND', 'AMATE_APP_PORT'];
const env = Object.fromEntries(keys.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const server = spawn(process.execPath, ['--watch', 'server.mjs'], { env, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', code => { process.exitCode = code ?? 0; });
