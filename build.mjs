import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

function stripModuleSyntax(code) {
  return code
    // Remove import blocks: import { ... } from './...';
    .replace(/^import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    // Remove trailing export { ... };
    .replace(/^export\s+\{[\s\S]*?\};\s*$/gm, '')
    // Replace leading export declarations: export const/let/var/function/class
    .replace(/^export\s+(?=(?:const|let|var|function|async\s+function|class)\b)/gm, '');
}

const css = [
  'css/base.css',
  'css/map.css',
  'css/ui.css'
].map(read).join('\n\n');

const jsFiles = [
  'js/data.js',
  'js/timers.js',
  'js/layout.js',
  'js/state.js',
  'js/game.js',
  'js/net.js'
];

const bundledJs = jsFiles
  .map((file) => `/* ===== ${file} ===== */\n${stripModuleSyntax(read(file))}`)
  .join('\n\n');

const templateHtml = read('index.module.html');
const outHtml = templateHtml
  .replace('<!-- __INLINE_CSS__ -->', `<style>\n${css}\n</style>`)
  .replace('<!-- __INLINE_JS__ -->', `<script>\n${bundledJs}\n</script>`);

fs.writeFileSync(path.join(__dirname, 'index.html'), outHtml, 'utf8');
console.log(`Built self-contained index.html (v1.1a): ${Buffer.byteLength(outHtml, 'utf8').toLocaleString()} bytes`);
