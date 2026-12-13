import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const { frameworkWeb: sha } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected a pinned Framework commit');
// Short paths leave room for pnpm task files on Windows. Identity still uses all 40 digits.
export const checkout = join(root, '.local-runtime', sha.slice(0, 16));

export function verifyCheckout() {
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', windowsHide: true });
  if (git('rev-parse', 'HEAD').trim() !== sha) throw new Error('Unexpected Framework checkout');
  git('diff', '--exit-code', '--quiet', 'HEAD', '--');
}
