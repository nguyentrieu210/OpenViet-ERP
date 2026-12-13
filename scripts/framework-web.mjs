// ERP packages the Framework build. All UI code, dependencies and Vite configuration live there.
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { frameworkWeb: sha } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const repo = 'https://github.com/nguyentrieu210/OpenViet-Framework.git';
const action = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected a pinned Framework commit');
if (!['build', 'dev', 'typecheck'].includes(action)) throw new Error('Expected build, dev or typecheck');

// pnpm writes long task-state filenames. Keep the Windows cache path short,
// but verify the full commit before installing or executing any web code.
const cwd = join(root, '.local-runtime', sha.slice(0, 16));
const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
mkdirSync(cwd, { recursive: true });
if (!existsSync(join(cwd, '.git'))) run('git', ['init', '--quiet']);
if (!existsSync(join(cwd, 'package.json'))) {
  run('git', ['fetch', '--no-tags', '--depth=1', repo, sha]);
  run('git', ['checkout', '--quiet', '--detach', sha]);
}
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
if (head !== sha) throw new Error('Unexpected Framework checkout');
run('git', ['diff', '--exit-code', '--quiet', 'HEAD', '--']);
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
