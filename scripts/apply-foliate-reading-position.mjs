// Keep the locally ported reader fixes reproducible with the pinned submodule.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const engine = fileURLToPath(new URL('../packages/foliate-js/', import.meta.url));
const patch = fileURLToPath(new URL('../patches/foliate-reading-position.patch', import.meta.url));
const apply = (...args) => spawnSync('git', ['apply', ...args, patch], { cwd: engine, encoding: 'utf8' });
if (apply('--reverse', '--check').status !== 0) {
  const result = apply();
  if (result.status !== 0) throw new Error(`Cannot apply the reading-position patch: ${result.stderr || result.error}`);
}
