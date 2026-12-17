import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(root, 'src/app.js')], bundle: true, format: 'esm', minify: true,
  target: ['safari15'], outfile: path.join(out, 'app.js'), logLevel: 'warning',
});
const cp = (from, to) => fs.copyFileSync(path.join(root, from), path.join(out, to));
cp('src/index.html', 'index.html');
cp('src/style.css', 'style.css');
cp('src/manifest.webmanifest', 'manifest.webmanifest');
cp('node_modules/leaflet/dist/leaflet.css', 'leaflet.css');
cp('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs');
for (const f of fs.readdirSync(path.join(root, 'src/icons'))) cp(`src/icons/${f}`, f);

const files = [];
const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
  const p = path.join(d, e.name);
  e.isDirectory() ? walk(p) : files.push('./' + path.relative(out, p));
});
walk(out);
const hash = crypto.createHash('sha1');
files.sort().forEach(f => hash.update(fs.readFileSync(path.join(out, f))));
const version = hash.digest('hex').slice(0, 10);
const list = ['./', ...files.filter(f => f !== './index.html'), './index.html'];
fs.writeFileSync(path.join(out, 'sw.js'), fs.readFileSync(path.join(root, 'src/sw.js'), 'utf8')
  .replace('__VERSION__', version).replace('__FILES__', JSON.stringify(list)));
console.log('build', version, files.length, 'arquivos');
