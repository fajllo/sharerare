// Builds the npm package for the command-line client into dist/npm and packs
// it into dist/sharerare-<version>.tgz. The package holds only what the CLI
// needs: the CLI itself and the protocol, ZIP and QR code it shares with the
// web page. Publish with: npm publish dist/sharerare-<version>.tgz
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'npm');
const app = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'cli', 'npm.json'), 'utf8'));
pkg.dependencies = { 'node-datachannel': app.dependencies['node-datachannel'] };

rmSync(out, { recursive: true, force: true });
const copy = (from, to = from) => {
  mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
  copyFileSync(path.join(root, from), path.join(out, to));
};
for (const file of ['cli/sharerare.js', 'cli/fast.js', 'cli/lan.js', 'cli/picker.js', 'public/js/mesh.js', 'public/js/zip.js', 'public/vendor/uqr.js', 'LICENSE']) copy(file);
copy('cli/README.md', 'README.md');
copy('node_modules/uqr/LICENSE', 'third-party/uqr-LICENSE');
writeFileSync(path.join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

const tarball = execFileSync('npm', ['pack', '--pack-destination', path.join(root, 'dist')], { cwd: out, encoding: 'utf8' }).trim().split('\n').pop();
console.log(path.join('dist', tarball));
