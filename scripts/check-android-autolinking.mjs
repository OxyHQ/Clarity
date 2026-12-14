/**
 * The Android device session module autolinks only when the installed
 * @oxy.so/services is the version the app declares; `oxy-doctor-expo-android`
 * then requires its Kotlin sources. Runs in `bun run check` (CI's Lint & Test).
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const fromApp = createRequire(resolve('packages/frontend/package.json'));
const expected = fromApp('./package.json').dependencies?.['@oxy.so/services'];
const installed = fromApp('@oxy.so/services/package.json').version;
if (typeof expected !== 'string' || expected !== installed) {
  console.error('Installed Oxy Services does not match the app declaration');
  process.exit(1);
}

const doctor = spawnSync(
  'bun',
  [
    'run',
    'oxy-doctor-expo-android',
    '--project-root=packages/frontend',
    '--require-source=SharedDeviceSessionPublish.kt',
    '--require-source=SharedDeviceSessionSweep.kt',
    '--require-source=OxyDeviceSessionStore.kt',
  ],
  { stdio: 'inherit' },
);
process.exit(doctor.status ?? 1);
