// Revisa que la interfaz no use sintaxis que Safari 12 (iPad con iOS 12) no entiende.
// Si aparece alguna, ese Safari no carga app.js y LocalFlix queda en blanco.
// Uso: npm run check

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// Quita comentarios y el texto de strings/plantillas (conserva el código dentro de ${…}).
function codeOnly(src) {
  let out = '';
  let i = 0;
  const tpl = []; // profundidad de llaves dentro de cada ${ abierto
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const chunk = src.slice(i, end < 0 ? src.length : end + 2);
      out += chunk.replace(/[^\n]/g, ' ');
      i += chunk.length;
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
      i++;
      out += '""';
      continue;
    }
    if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === 0)) {
      if (c === '}') tpl.pop();
      i++;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') i += 2;
        else if (src[i] === '$' && src[i + 1] === '{') break;
        else {
          if (src[i] === '\n') out += '\n';
          i++;
        }
      }
      if (src[i] === '$') {
        tpl.push(0);
        i += 2;
        out += '`${';
      } else {
        i++;
        out += '``';
      }
      continue;
    }
    if (tpl.length && c === '{') tpl[tpl.length - 1]++;
    if (tpl.length && c === '}') tpl[tpl.length - 1]--;
    out += c;
    i++;
  }
  return out;
}

const RULES = [
  [/\?\.(?!\d)/, 'encadenamiento opcional `?.`'],
  [/\?\?/, 'operador `??`'],
  [/(\|\||&&)=/, 'asignación lógica `||=` / `&&=`'],
  [/\(\?<[=!]/, 'lookbehind en expresión regular'],
  [/(^|[\s{;])#[a-zA-Z_]\w*\s*[=;(]/, 'campo o método privado `#nombre`'],
  [/\bstatic\s*\{/, 'bloque `static {}`'],
  [/\d_\d/, 'separador numérico `1_000`'],
  [/\.(at|findLast|findLastIndex|replaceAll|matchAll|toSorted|toReversed)\(/, 'método que Safari 12 no tiene'],
  [/\b(structuredClone|globalThis|queueMicrotask|ResizeObserver)\b/, 'API que Safari 12 no tiene'],
  [/Promise\.(allSettled|any)\b/, 'Promise.allSettled / Promise.any'],
];

let bad = 0;
for (const rel of ['public/app.js']) {
  const lines = codeOnly(fs.readFileSync(path.join(ROOT, rel), 'utf8')).split('\n');
  lines.forEach((line, n) => {
    for (const [re, what] of RULES) {
      if (re.test(line)) {
        console.log(`${rel}:${n + 1}: ${what}\n    ${line.trim().slice(0, 120)}`);
        bad++;
      }
    }
  });
}

// CSS: propiedades sin soporte en Safari 12 que desarman el diseño si no tienen alternativa.
const css = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
css.split('\n').forEach((line, n) => {
  if (/(^|[\s{;])inset\s*:/.test(line)) {
    console.log(`public/style.css:${n + 1}: \`inset\` (usa top/right/bottom/left)\n    ${line.trim().slice(0, 120)}`);
    bad++;
  }
});

if (bad) {
  console.log(`\n${bad} problema(s): Safari 12 no podría usar LocalFlix.`);
  process.exit(1);
}
console.log('OK: compatible con Safari 12.');
