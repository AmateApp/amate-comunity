import { run } from '@tauri-apps/cli';
import tauri from '../src-tauri/tauri.conf.json' with { type: 'json' };

const [platform, command = '--help', ...flags] = process.argv.slice(2);
if (!['android', 'ios'].includes(platform)) throw new Error('Choose android or ios.');
const args = [platform, command, ...flags];
if (['dev', 'build', 'run'].includes(command) && !flags.includes('--help') && !flags.includes('-h')) {
  const release = command !== 'dev' && !flags.includes('--debug') && !flags.includes('-d');
  const value = process.env.AMATE_MOBILE_WEB_URL || (!release && 'http://localhost:3180');
  if (!value) throw new Error('Set AMATE_MOBILE_WEB_URL to the HTTPS origin of your installation.');
  const origin = new URL(value);
  const local = !release && origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !local) || origin.username || origin.password || origin.href !== origin.origin + '/') {
    throw new Error('Use an HTTPS origin. Local development also supports loopback HTTP.');
  }
  const config = { app: { windows: [{ ...tauri.app.windows[0], url: new URL('/app', origin).href }] } };
  args.push('--config', JSON.stringify(config));
}
await run(args, 'pnpm tauri');
