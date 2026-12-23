import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { appName } from '../../apps/web/src/lib/app-name';

const mobile = (path: string) => readFileSync(new URL('../../apps/mobile/' + path, import.meta.url), 'utf8');

it('keeps the native display names and fallback page in sync with the web app', () => {
  const config = JSON.parse(mobile('src-tauri/tauri.conf.json'));
  expect(config.app.windows[0].title).toBe(appName);
  expect(mobile('src-tauri/gen/android/app/src/main/res/values/strings.xml')).toContain('<string name="app_name">' + appName + '</string>');
  expect(mobile('src-tauri/gen/apple/project.yml')).toContain('CFBundleDisplayName: ' + appName);
  expect(mobile('src-tauri/gen/apple/amate-mobile_iOS/Info.plist')).toContain('<key>CFBundleDisplayName</key>\n\t<string>' + appName + '</string>');
  expect(mobile('www/index.html')).toContain('<title>' + appName + '</title>');
});
