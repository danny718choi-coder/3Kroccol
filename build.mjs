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
  'js/battle.js',
  'js/kangcao.js',
  'js/fx.js',
  'js/chat.js',
  'js/ai.js',
  'js/replay.js',
  'js/net.js'
];

const bundledJs = jsFiles
  .map((file) => {
    const code = stripModuleSyntax(read(file));
    if (file === 'js/net.js') {
      return `/* ===== pre-net globals ===== */\nif (typeof attachBattleGlobals === "function") attachBattleGlobals();\nif (typeof attachKangCaoGlobals === "function") attachKangCaoGlobals();\nif (typeof attachFXGlobals === "function") attachFXGlobals();
if (typeof attachChatGlobals === "function") attachChatGlobals();\nif (typeof attachAIGlobals === "function") attachAIGlobals();
if (typeof attachReplayGlobals === "function") attachReplayGlobals();\n\n/* ===== ${file} ===== */\n${code}`;
    }
    return `/* ===== ${file} ===== */\n${code}`;
  })
  .join('\n\n');

const templateHtml = read('index.module.html');
const finalJs = bundledJs + '\nif (typeof attachBattleGlobals === "function" && !window.__getBattleSyncState) attachBattleGlobals();\nif (typeof attachKangCaoGlobals === "function" && !window.__getKangCaoSyncState) attachKangCaoGlobals();\n';
const outHtml = templateHtml
  .replace('<!-- __INLINE_CSS__ -->', `<style>\n${css}\n</style>`)
  .replace('<!-- __INLINE_JS__ -->', `<script>\n${finalJs}\n</script>`);

fs.writeFileSync(path.join(__dirname, 'index.html'), outHtml, 'utf8');
console.log(`Built self-contained index.html (v2.8.10): ${Buffer.byteLength(outHtml, 'utf8').toLocaleString()} bytes`);
