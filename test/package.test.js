// The npm package for the CLI: exactly the files it needs, one dependency,
// and it runs from the packed layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

test('npm package: contents, metadata, and it runs', () => {
  const tarball = execFileSync('node', ['scripts/pack-cli.mjs'], { encoding: 'utf8' }).trim().split('\n').pop();
  const files = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(files, [
    'package/LICENSE', 'package/README.md', 'package/cli/fast.js', 'package/cli/lan.js', 'package/cli/picker.js', 'package/cli/sharerare.js', 'package/package.json',
    'package/public/js/mesh.js', 'package/public/js/zip.js', 'package/public/vendor/uqr.js', 'package/third-party/uqr-LICENSE',
  ]);
  const pkg = JSON.parse(readFileSync('dist/npm/package.json', 'utf8'));
  assert.equal(pkg.name, 'sharerare');
  assert.equal(pkg.bin.sharerare, 'cli/sharerare.js');
  assert.deepEqual(Object.keys(pkg.dependencies), ['node-datachannel']);
  assert.equal(pkg.private, undefined, 'publishable');
  assert.ok(!JSON.stringify(pkg).includes('@'), 'no e-mail addresses in the metadata');
  const cli = path.resolve('dist/npm/cli/sharerare.js');
  assert.equal(execFileSync('node', [cli, '--version'], { encoding: 'utf8' }).trim(), pkg.version);
  assert.match(execFileSync('node', [cli, '--help'], { encoding: 'utf8' }), /sharerare send <file\|folder\.\.\.>/);
});
