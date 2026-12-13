// ERP packages the Framework build. All UI code, dependencies and Vite configuration live there.
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { checkout as cwd, sha, verifyCheckout } from './framework-cache.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const repo = 'https://github.com/nguyentrieu210/OpenViet-Framework.git';
const action = process.argv[2];
if (!['build', 'dev', 'typecheck'].includes(action)) throw new Error('Expected build, dev or typecheck');

const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
mkdirSync(cwd, { recursive: true });
if (!existsSync(join(cwd, '.git'))) run('git', ['init', '--quiet']);
if (!existsSync(join(cwd, 'package.json'))) {
  run('git', ['fetch', '--no-tags', '--depth=1', repo, sha]);
  run('git', ['checkout', '--quiet', '--detach', sha]);
}
verifyCheckout();
console.log('OpenViet Framework web @ ' + sha);
// Fixed commands also work with the Windows Corepack shim.
const commands = {
  typecheck: 'corepack pnpm typecheck',
  build: 'corepack pnpm build:erp',
  dev: 'corepack pnpm dev:erp',
};
const options = { cwd, stdio: 'inherit', windowsHide: true };
execSync('corepack pnpm install --frozen-lockfile', options);
execSync(commands[action], options);
if (action === 'build') {
  cpSync(join(cwd, 'apps/web/dist-erp'), join(root, 'apps/web/dist'), { recursive: true });
}
