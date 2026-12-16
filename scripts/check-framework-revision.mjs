// Check the cross-app build contract before invoking Cargo or the web wrapper.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const { frameworkWeb } = JSON.parse(read('package.json'));
assert.match(frameworkWeb, /^[a-f0-9]{40}$/);
const url = 'https://github.com/nguyentrieu210/OpenViet-Framework.git';
const manifest = read('Cargo.toml').split(/\r?\n/);
const packages = read('Cargo.lock').split(/^\[\[package\]\]\s*$/m);
for (const name of ['ovf-core', 'ovf-engine', 'ovf-plugins', 'ovf-server']) {
  const deps = manifest.filter((line) => line.split('=')[0].trim() === name);
  assert.equal(deps.length, 1, 'Expected one workspace dependency for ' + name);
  const field = (key) => deps[0].match(new RegExp('\\b' + key + '\\s*=\\s*"([^"]+)"'))?.[1];
  assert.equal(field('git'), url, name + ' must use the Framework repository');
  assert.equal(field('rev'), frameworkWeb, name + ' differs from frameworkWeb');
  const locked = packages.filter((pkg) => pkg.match(/^name = "([^"]+)"/m)?.[1] === name);
  assert.equal(locked.length, 1, 'Expected one locked source for ' + name);
  assert.equal(locked[0].match(/^source = "([^"]+)"/m)?.[1],
    'git+' + url + '?rev=' + frameworkWeb + '#' + frameworkWeb, name + ' differs in Cargo.lock');
}
console.log('Framework web and four Rust dependencies agree at ' + frameworkWeb);
