// Finds a fragment shader in a .frag, .glsl, .js, .ts, .html, .vue or similar file, remembers which line every line
// came from, and rewrites it for measurement. No GLSL parser: a tokeniser is enough for each rewrite used here.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Fail } from './chrome.mjs';

const GLSL_FILE = /\.(frag|fs|glsl|fsh|vert|vs|frg)$/i;

/** Blanks comments but keeps every newline and column, so positions still match the original. */
export const uncomment = s => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, c => c.replace(/[^\n]/g, ' '));

const lineAt = (text, index) => { let n = 1; for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++; return n; };

/** Every string and template literal in JavaScript or TypeScript, with its name and its ${...} parts kept apart. */
function literals(code, firstLine = 1) {
  const out = [];
  let i = 0, significant = '';
  const template = start => {
    const parts = [];
    let from = start + 1;
    for (i = from; i < code.length; i++) {
      if (code[i] === '\\') { i++; continue; }
      if (code[i] === '`') break;
      if (code[i] === '$' && code[i + 1] === '{') {
        parts.push({ text: code.slice(from, i), at: from });
        const open = i + 2;
        let depth = 1;
        for (i = open; i < code.length && depth; i++) {
          if (code[i] === '{') depth++;
          else if (code[i] === '}') depth--;
          else if (code[i] === '`') { template(i); }
        }
        parts.push({ expr: code.slice(open, i - 1).trim(), at: open });
        from = i--;
      }
    }
    parts.push({ text: code.slice(from, i), at: from });
    return parts;
  };
  while (i < code.length) {
    const c = code[i], two = code.slice(i, i + 2);
    if (two === '//') { while (i < code.length && code[i] !== '\n') i++; continue; }
    if (two === '/*') { const end = code.indexOf('*/', i + 2); i = end < 0 ? code.length : end + 2; continue; }
    if (c === '/' && /[(,=:[!&|?{};\n]|^$/.test(significant)) {
      let set = false;
      for (i++; i < code.length && code[i] !== '\n' && (code[i] !== '/' || set); i++) { if (code[i] === '\\') i++; else if (code[i] === '[') set = true; else if (code[i] === ']') set = false; }
      i++; significant = '/'; continue;
    }
    if (c === '`' || c === '"' || c === "'") {
      const start = i;
      let parts;
      if (c === '`') parts = template(start);
      else {
        for (i++; i < code.length && code[i] !== c && code[i] !== '\n'; i++) if (code[i] === '\\') i++;
        parts = [{ text: code.slice(start + 1, i), at: start + 1 }];
      }
      const name = code.slice(Math.max(0, start - 160), start).match(/([\w$]+)\s*(?::\s*\w+\s*)?[:=]\s*(?:\(\s*)?(?:\/\*(?:(?!\*\/)[\s\S])*\*\/\s*)?[\w.]*$/)?.[1];
      for (const p of parts) p.line = firstLine - 1 + lineAt(code, p.at);
      if (/^`?\s*\.trim\(/.test(code.slice(i, i + 40)) && parts[0].text !== undefined) {
        const lead = parts[0].text.match(/^\s*/)[0];
        parts[0].line += lead.split('\n').length - 1;
        parts[0].text = parts[0].text.slice(lead.length);
      }
      out.push({ name, quote: c, parts });
      i++; significant = c; continue;
    }
    if (!/\s/.test(c)) significant = c;
    i++;
  }
  return out;
}

const cook = (text, quote) => text.replace(/\\(\r?\n|[\s\S])/g, (_, c) => ({ n: '\n', t: '\t', '`': '`', $: '$', '\\': '\\', '"': '"', "'": "'" }[c] ?? (/\n/.test(c) ? '' : c)));

function readText(path) {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Fail(`No such file: ${path}`, 2);
  return readFileSync(path, 'utf8');
}

function hostLiterals(path, code) {
  if (!/\.(html?|vue|svelte|astro)$/i.test(path)) return literals(code);
  const out = [];
  for (const m of code.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const at = m.index + m[0].indexOf('>') + 1, line = lineAt(code, at);
    const type = m[1].match(/type\s*=\s*["']?([^"'\s>]+)/i)?.[1] ?? '';
    if (/shader|glsl/i.test(type)) out.push({ name: m[1].match(/id\s*=\s*["']?([\w-]+)/i)?.[1] ?? type, parts: [{ text: m[2], line }] });
    else out.push(...literals(m[2], line));
  }
  return out;
}

const plain = l => uncomment(l.parts.map(p => p.text ?? ` ${p.expr} `).join(''));
const isFragment = t => /\bvoid\s+mainImage\s*\(/.test(t) || (/\bvoid\s+main\s*\(/.test(t) && !/\bgl_Position\b/.test(t) && /\bgl_Frag(Color|Data)\b|\bout\s+(lowp\s+|mediump\s+|highp\s+)?vec[234]\b/.test(t));
const isVertex = t => /\bvoid\s+main\s*\(/.test(t) && /\bgl_Position\b/.test(t);

/** Text plus, for every line, the file and line a person would open to edit it. */
class Source {
  constructor() { this.lines = [{ text: '', at: null }]; }
  add(text, file, line) {
    text.split(/\r?\n/).forEach((part, i) => {
      if (i) this.lines.push({ text: '', at: null });
      const last = this.lines.at(-1);
      last.text += part;
      if (part.trim() && file) last.at ??= { file, line: line + i, col: last.text.length - part.length };
    });
    return this;
  }
  append(other) { other.lines.forEach((l, i) => { if (i) this.lines.push({ text: '', at: null }); const last = this.lines.at(-1); last.text += l.text; last.at ??= l.at; }); return this; }
  get text() { return this.lines.map(l => l.text).join('\n'); }
}

function follow(path) {
  for (const p of [path, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.glsl', '.frag', '/index.ts', '/index.js'].map(e => path + e), path.replace(/\.js$/, '.ts')]) if (existsSync(p) && statSync(p).isFile()) return p;
}

/** Resolves ${name}: a --sub value, a constant in the same file, or one level of import at a time. */
function lookup(expr, file, code, subs, depth) {
  if (expr in subs) return new Source().add(String(subs[expr]));
  if (depth > 6) throw new Fail(`\${${expr}} includes itself.`);
  const fixed = expr.match(/^([\w$]+)\.toFixed\((\d*)\)$/), name = fixed ? fixed[1] : expr;
  if (/^-?[\d.]+$/.test(name)) return new Source().add(name);
  if (/^[\w$]+$/.test(name)) {
    const literal = hostLiterals(file, code).find(l => l.name === name && l.quote);
    if (literal) return expand(literal, file, code, subs, depth + 1);
    const number = code.match(new RegExp(`(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*(-?[\\d.]+(?:e-?\\d+)?)\\s*(?:as const\\s*)?[;,\\n]`));
    if (number) return new Source().add(fixed ? Number(number[1]).toFixed(Number(fixed[2] || 0)) : String(Number(number[1])));
    for (const [, names, from] of code.matchAll(/import\s+([^'"]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const hit = names.match(new RegExp(`(?:^|[{,\\s])(?:([\\w$]+)\\s+as\\s+)?${name.replace(/\$/g, '\\$')}(?=[\\s,}]|$)`));
      if (!hit || !/^\./.test(from)) continue;
      const path = follow(resolve(dirname(file), from.replace(/\?.*$/, '')));
      if (!path) continue;
      const text = readText(path);
      return GLSL_FILE.test(path) || /\?raw/.test(from) ? new Source().add(text, path, 1) : lookup(hit[1] ?? name, path, text, subs, depth + 1);
    }
  }
  throw new Fail(`Cannot work out \${${expr}} without running the code. Give it with --sub '${expr}=VALUE', or run "grab" on the page that uses the shader.`, 2);
}

function expand(literal, file, code, subs, depth = 0) {
  const out = new Source();
  for (const p of literal.parts) p.expr === undefined ? out.add(literal.quote ? cook(p.text, literal.quote) : p.text, file, p.line) : out.append(lookup(p.expr, file, code, subs, depth));
  return out;
}

/** #include "file.glsl" as bundler plugins read it, and #include <chunk> as three.js reads it. */
function includes(source, file, seen = []) {
  const out = new Source();
  source.lines.forEach((l, i) => {
    if (i) out.lines.push({ text: '', at: null });
    const m = l.text.match(/^\s*#include\s+(?:<([\w]+)>|["']?([^"';<>\s]+)["']?;?)\s*$/);
    if (!m) { Object.assign(out.lines.at(-1), l); return; }
    if (m[1]) {
      if (m[1] === 'tonemapping_fragment') return;
      if (/^(colorspace|encodings)_fragment$/.test(m[1])) { out.lines.at(-1).text = 'gl_FragColor.rgb = mix(1.055 * pow(max(gl_FragColor.rgb, 0.), vec3(1. / 2.4)) - .055, 12.92 * gl_FragColor.rgb, vec3(lessThanEqual(gl_FragColor.rgb, vec3(.0031308))));'; return; }
      let dir = dirname(file), chunk;
      while (!chunk && dir !== dirname(dir)) { const p = join(dir, 'node_modules/three/src/renderers/shaders/ShaderChunk', `${m[1]}.glsl.js`); if (existsSync(p)) chunk = p; dir = dirname(dir); }
      if (!chunk) throw new Fail(`Cannot find the three.js chunk <${m[1]}> in node_modules. Run "grab" on the page instead.`);
      const code = readText(chunk);
      out.append(includes(expand(literals(code)[0], chunk, code, {}), chunk, [...seen, chunk]));
      return;
    }
    const path = follow(resolve(dirname(l.at?.file ?? file), m[2]));
    if (!path) throw new Fail(`#include ${m[2]}: no such file next to ${file}.`);
    if (seen.includes(path)) throw new Fail(`#include ${m[2]} includes itself.`);
    out.append(includes(new Source().add(readText(path), path, 1), path, [...seen, path]));
  });
  return out;
}

const SHADERTOY = ['vec3 iResolution', 'float iTime', 'float iTimeDelta', 'float iFrameRate', 'int iFrame', 'vec4 iMouse', 'vec4 iDate', 'float iSampleRate',
  'float iChannelTime[4]', 'vec3 iChannelResolution[4]', 'sampler2D iChannel0', 'sampler2D iChannel1', 'sampler2D iChannel2', 'sampler2D iChannel3'];

/** Loads one fragment shader. `text` lets a caller supply contents that are not on disk, such as an older version. */
export function loadShader(path, { pick, subs = {}, three, text } = {}) {
  const file = resolve(path), code = text ?? readText(file);
  if (!code.trim()) throw new Fail(`${path} is empty.`, 2);
  let source, vertex, name = path.split('/').pop(), host = '', extra;
  if (GLSL_FILE.test(file) || (!/\.(m?[jt]sx?|cjs|html?|vue|svelte|astro)$/i.test(file) && isFragment(uncomment(code)))) {
    source = new Source().add(code, file, 1);
    if (!isFragment(uncomment(includes(source, file).text))) throw new Fail(`${path} has no fragment main(). ${isVertex(uncomment(code)) ? 'It is a vertex shader.' : 'It needs void main() writing gl_FragColor or an out vec4, or a Shadertoy mainImage().'}`, 2);
    const twin = file.replace(/\.(frag|fs|fsh)$/i, m => ({ '.frag': '.vert', '.fs': '.vs', '.fsh': '.vsh' })[m.toLowerCase()] ?? m);
    if (twin !== file && existsSync(twin)) vertex = includes(new Source().add(readText(twin), twin, 1), twin).text;
    if (existsSync(`${file}.json`)) extra = JSON.parse(readText(`${file}.json`));
  } else {
    host = code;
    const all = hostLiterals(file, code), found = all.filter(l => isFragment(plain(l)));
    if (!found.length) throw new Fail(`No fragment shader found in ${path}. If it is put together from pieces at run time, run "grab" on the page that shows it.`, 2);
    const label = (l, i) => `${i + 1}: ${l.name ?? 'unnamed'} (line ${l.parts[0].line})`;
    const chosen = pick ? found.find((l, i) => l.name === pick || String(i + 1) === String(pick)) : found.length === 1 ? found[0] : null;
    if (!chosen) throw new Fail(`${pick ? `No shader called "${pick}"` : 'More than one fragment shader'} in ${path}. Choose with --pick:\n  ${found.map(label).join('\n  ')}`, 2);
    source = expand(chosen, file, code, subs);
    name += chosen.name ? ` ${chosen.name}` : '';
    const verts = all.filter(l => isVertex(plain(l)));
    const stem = s => (s ?? '').toLowerCase().replace(/frag(ment)?|vert(ex)?|shader|fs|vs|_|-/g, '');
    const mate = verts.length === 1 ? verts[0] : verts.find(l => stem(l.name) === stem(chosen.name));
    if (mate) try { vertex = expand(mate, file, code, subs).text; } catch { /* a made-up vertex shader will do */ }
  }
  source = includes(source, file);
  const bare = uncomment(source.text), notes = [];
  const version = /^\s*#version\s+300\s+es/m.test(bare) ? 2 : 1;
  const dress = lines => { source = new Source().add(`${lines.join('\n')}\n`).append(source); };
  const isThree = three ?? (version === 1 && !/\bprecision\s+\w+p\s+float/.test(bare) && !/RawShaderMaterial/.test(host) && /\bthree\b|ShaderMaterial|shaderMaterial\(/i.test(host));
  let gl = version;
  if (/\bvoid\s+mainImage\s*\(/.test(bare) && !/\bvoid\s+main\s*\(/.test(bare)) {
    if (version === 2) throw new Fail('A Shadertoy shader has no #version line. Remove it.');
    const declared = u => new RegExp(`\\buniform\\s+[^;]*\\b${u.split(' ')[1].replace(/\[.*/, '')}\\b`).test(bare);
    dress(['#version 300 es', 'precision highp float; precision highp int; precision highp sampler2D;', 'out vec4 fl_toy;', ...SHADERTOY.filter(u => !declared(u)).map(u => `uniform ${u};`)]);
    source.add('\nvoid main() { vec4 c = vec4(0., 0., 0., 1.); mainImage(c, gl_FragCoord.xy); fl_toy = vec4(c.rgb, 1.); }');
    gl = 2;
    notes.push('Shadertoy mainImage: one pass only, no buffers');
  } else if (isThree) {
    const own = /\bout\s+(\w+p\s+)?vec4\b/.test(bare);
    dress(['#version 300 es', 'precision highp float; precision highp int;', '#define varying in', ...(own ? [] : ['layout(location = 0) out highp vec4 pc_fragColor;', '#define gl_FragColor pc_fragColor']),
      '#define texture2D texture', '#define textureCube texture', 'uniform vec3 cameraPosition; uniform mat4 viewMatrix; uniform bool isOrthographic;']);
    if (vertex) vertex = `#version 300 es\nprecision highp float; precision highp int;\n#define varying out\n#define attribute in\n#define texture2D texture\nuniform mat4 modelMatrix, modelViewMatrix, projectionMatrix, viewMatrix; uniform mat3 normalMatrix; uniform vec3 cameraPosition;\nin vec3 position; in vec3 normal; in vec2 uv;\n${vertex}`;
    gl = 2;
    notes.push('three.js ShaderMaterial: its usual prefix was added');
  }
  if (vertex && /#version\s+300/.test(vertex) !== (gl === 2)) vertex = undefined;
  return { name, file, host, gl, text: source.text, map: source.lines.map(l => l.at), vertex, notes, values: { ...hostValues(host), ...extra?.uniforms }, straightAlpha: /premultipliedAlpha\s*:\s*false/.test(host) };
}

/** Starting values written next to the shader, such as three's `uSpeed: { value: 0.4 }` or gl.uniform1f(loc.uSpeed, 0.4). */
function hostValues(host) {
  const out = {}, code = uncomment(host);
  const number = '(-?[\\d.]+(?:e-?\\d+)?)';
  for (const [, name, value] of code.matchAll(new RegExp(`\\b(\\w+)\\s*:\\s*\\{\\s*value\\s*:\\s*${number}\\s*[,}]`, 'g'))) out[name] = Number(value);
  for (const [, name, value] of code.matchAll(new RegExp(`uniform1[fi]\\([^;]*?\\b(u\\w+)['"]?\\s*\\)?\\s*,\\s*${number}\\s*\\)`, 'g'))) out[name] = Number(value);
  for (const [, name, value] of code.matchAll(/\b(\w+)\s*:\s*\{\s*value\s*:\s*new\s+(?:THREE\.)?Color\(\s*['"](#[\da-f]{3,8})['"]/gi)) out[name] = value;
  for (const [, name, value] of code.matchAll(/\b(\w+)\s*:\s*\{\s*value\s*:\s*new\s+(?:THREE\.)?Vector[234]\(([-\d.,\s]+)\)/g)) out[name] = value.split(',').map(Number);
  return out;
}

export const where = (shader, line) => { const at = shader.map[line - 1]; return at ? `${at.file.split('/').pop()}:${at.line}` : 'the prefix this tool added'; };

/** Turns the driver's log into messages with the source line and a caret under the token it named. */
export function explain(shader, log) {
  const lines = shader.text.split('\n'), out = [];
  // The driver quotes a line break as the bad token when #version is late.
  for (const raw of log.replace(/\0/g, '').replace(/'\s*\n[^']*'\s*:\s*/g, '').split('\n').filter(l => l.trim())) {
    const m = raw.match(/^(ERROR|WARNING):\s*\d+:(\d+):\s*(?:'([^']*)'\s*:\s*)?(.*)$/);
    if (!m) { if (!/^\d+ (compilation )?errors?/.test(raw)) out.push(raw); continue; }
    const [, level, n, token, message] = m, text = lines[n - 1] ?? '';
    const col = token ? text.search(new RegExp(`(?<!\\w)${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)) : -1;
    const lead = text.match(/^\s*/)[0].length, from = Math.max(lead, col - 90), width = 150;
    out.push(`${level.toLowerCase()}: ${where(shader, n)}: ${token ? `'${token}' ` : ''}${message}\n    ${text.slice(from, from + width)}${col >= 0 ? `\n    ${' '.repeat(col - from)}${'^'.repeat(Math.max(1, token.length))}` : ''}`);
  }
  const hint = /No precision specified/.test(log) ? 'hint: add "precision highp float;" at the top. If three.js ShaderMaterial adds it for you, pass --three.'
    : /#?version.*(first|line)/i.test(log) ? 'hint: #version must be the very first characters. Start the literal with `#version, or .trim() it.'
    : /GL_OES_standard_derivatives|dFdx|fwidth/.test(log) ? 'hint: WebGL 1 needs "#extension GL_OES_standard_derivatives : enable" and gl.getExtension("OES_standard_derivatives").' : '';
  return [...new Set(out)].slice(0, 6).concat(hint || []).join('\n');
}

// ---- Rewrites. Each returns new source text that keeps the picture unless its purpose is to change it.

const TOKEN = /[A-Za-z_]\w*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[uUfF]?|<<=|>>=|[-+*/%&|^=!<>]=|\+\+|--|&&|\|\||\s+|[^\s\w]/g;

/** Adds declarations after #version, #extension and precision statements, then replaces main(). */
function graft(text, declarations, body) {
  const lines = text.split('\n');
  let at = 0;
  lines.forEach((l, i) => { if (/^\s*#(version|extension)/.test(l)) at = i + 1; });
  // Conditional blocks around #extension must stay whole.
  let open = 0;
  lines.forEach((l, i) => { if (i < at) { if (/^\s*#if/.test(l)) open++; if (/^\s*#endif/.test(l)) open--; } else if (open > 0 && /^\s*#endif/.test(l)) { open--; at = i + 1; } });
  lines.splice(at, 0, `precision highp float;\n${declarations}`);
  // The shader's own precision statement comes later in the text and still governs its own code.
  let out = lines.join('\n');
  if (body) out = `${out.replace(/\bvoid(\s+)main(\s*)\(\s*(void)?\s*\)/, 'void$1fl_main$2()')}\nvoid main() { fl_main(); ${body} }`;
  return out;
}

/** Moves the sample point by a fraction of a pixel, with resolution uniforms unchanged. */
export const shifted = text => graft(uncomment(text).replace(/\bgl_FragCoord\b/g, '(gl_FragCoord+fl_off)'), 'uniform highp vec4 fl_off;');

function output(text) {
  if (!/^\s*#version\s+300/m.test(text)) return v => `gl_FragColor = ${v};`;
  const [, type, name] = text.match(/\bout\s+(?:lowp\s+|mediump\s+|highp\s+)?(vec[234])\s+(\w+)/) ?? [];
  return name ? v => `${name} = ${type === 'vec4' ? v : `${type}(${v})`};` : null;
}

/** The body of every top-level function: { name, type, params, open, close } as token positions. */
function functions(tokens) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '{') {
      if (depth++ === 0) {
        let j = i - 1;
        while (/^\s+$/.test(tokens[j])) j--;
        if (tokens[j] !== ')') continue;
        const end = j;
        for (let d = 1; d && j > 0;) { j--; if (tokens[j] === ')') d++; else if (tokens[j] === '(') d--; }
        const params = tokens.slice(j + 1, end).join('');
        const before = tokens.slice(0, j).filter(t => !/^\s+$/.test(t));
        out.push({ name: before.at(-1), type: before.at(-2), params, open: i });
      }
    } else if (tokens[i] === '}' && --depth === 0 && out.length && out.at(-1).close === undefined) out.at(-1).close = i;
  }
  return out.filter(f => f.close);
}

const RISKS = { 1: ['pow() of a negative number', 'pow(max(x, 0.), y)'], 2: ['sqrt() of a negative number', 'sqrt(max(x, 0.))'], 3: ['log() of zero or less', 'log(max(x, 1e-6))'],
  4: ['acos() or asin() outside -1..1', 'clamp(x, -1., 1.)'], 5: ['normalize() of a zero vector', 'v / max(length(v), 1e-6)'], 6: ['inversesqrt() of zero or less', 'inversesqrt(max(x, 1e-6))'],
  7: ['pow() of a negative number with a whole exponent', 'x * x'], 8: ['mod() by zero', 'max(y, 1e-6)'] };
export const riskOf = id => RISKS[id];

/** Reports the line and kind of the first built-in called outside its defined range: those calls differ between GPUs. */
export function guarded(text) {
  const write = output(uncomment(text));
  if (!write) return null;
  const T = ['float', 'vec2', 'vec3', 'vec4'];
  const low = (t, v) => t === 'float' ? v : `min(${{ vec2: `${v}.x,${v}.y`, vec3: `min(${v}.x,${v}.y),${v}.z`, vec4: `min(${v}.x,${v}.y),min(${v}.z,${v}.w)` }[t]})`;
  const one = (name, kind, test) => T.map(t => `${t} fl_${name}(float l,${t} x){if(${test(t)})fl_mark(l,${kind}.);return ${name}(x);}`).join('');
  const lib = `uniform highp vec4 fl_off;vec2 fl_bad=vec2(0.);void fl_mark(float l,float k){if(fl_bad.x==0.)fl_bad=vec2(l,k);}
${T.map(t => `${t} fl_pow(float l,${t} x,${t} y){if(${low(t, 'x')}<0.)fl_mark(l,${t === 'float' ? 'y==floor(y)' : `all(equal(y,floor(y)))`}?7.:1.);return pow(x,y);}`).join('')}
${one('sqrt', 2, t => `${low(t, 'x')}<0.`)}${one('log', 3, t => `${low(t, 'x')}<=0.`)}${one('log2', 3, t => `${low(t, 'x')}<=0.`)}
${one('acos', 4, t => `${low(t, `(1.-abs(x))`)}<0.`)}${one('asin', 4, t => `${low(t, `(1.-abs(x))`)}<0.`)}${one('normalize', 5, () => 'dot(x,x)==0.')}${one('inversesqrt', 6, t => `${low(t, 'x')}<=0.`)}
${T.map(t => `${t} fl_mod(float l,${t} x,${t} y){if(${low(t, 'abs(y)')}==0.)fl_mark(l,8.);return mod(x,y);}`).join('')}${T.slice(1).map(t => `${t} fl_mod(float l,${t} x,float y){if(y==0.)fl_mark(l,8.);return mod(x,y);}`).join('')}`;
  let depth = 0, line = 1, skip = false;
  const code = uncomment(text).replace(/\bgl_FragCoord\b/g, '(gl_FragCoord+fl_off)').match(TOKEN).map((t, i, all) => {
    if (t === '{') depth++;
    if (t === '}') depth--;
    if (t === 'const') skip = true;
    if (t === ';') skip = false;
    const here = line;
    line += t.split('\n').length - 1;
    if (depth && !skip && /^(pow|sqrt|log2?|acos|asin|normalize|inversesqrt|mod)$/.test(t) && all.slice(i + 1, i + 3).join('').trim().startsWith('(')) {
      let j = i + 1;
      while (all[j] !== '(') j++;
      all[j] = `(${here}.,`;
      return `fl_${t}`;
    }
    return t;
  });
  return graft(code.join(''), lib, write('vec4(fl_bad, 0., 1.)'));
}

/** Rounds to 16-bit floats at inputs, assignments, returns and the built-ins that suffer most. An approximation. */
export function halved(text) {
  const bare = uncomment(text), es3 = /^\s*#version\s+300/m.test(bare);
  if (!/\bprecision\s+mediump\s+float/.test(bare)) return null;
  const sharp = new Set([...bare.matchAll(/\bhighp\s+\w+\s+(\w+)/g)].map(m => m[1]));
  const inputs = new Set([...bare.matchAll(/\b(?:uniform|varying|in)\s+(?:mediump\s+|lowp\s+)?(?:float|vec[234])\s+([^;(){}]+);/g)].flatMap(m => m[1].split(',').map(s => s.trim())).filter(n => /^\w+$/.test(n) && !sharp.has(n)));
  const round = t => `${t} fl_h(${t} x){highp ${t} a=abs(x);highp ${t} e=exp2(floor(log2(max(a,${t}(6.2e-5))))-10.);return min(floor(a/e+.5)*e,${t}(65504.))*sign(x);}`;
  const same = ['int', 'bool', 'ivec2', 'ivec3', 'ivec4', 'mat2', 'mat3', 'mat4'].map(t => `${t} fl_h(${t} x){return x;}`).join('');
  const floats = ['float', 'vec2', 'vec3', 'vec4'];
  const lib = `uniform highp vec4 fl_off;${floats.map(round).join('')}${same}`;
  const tokens = bare.match(TOKEN), out = [];
  let depth = 0, paren = 0, statement = 0, closers = 0, constant = false;
  const blank = t => t === undefined || /^\s+$/.test(t);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '#') { while (i < tokens.length && !tokens[i].includes('\n')) out.push(tokens[i++]); out.push(tokens[i] ?? ''); statement = out.length; continue; }
    if (/^[([]/.test(t)) paren++;
    if (/^[)\]]/.test(t)) paren--;
    if (t === '{') depth++;
    if (t === '}') depth--;
    if (t === 'const') constant = true;
    if (!depth) { out.push(t); if (/[;{}]/.test(t)) { statement = out.length; constant = false; } continue; }
    if (closers && paren === 0 && (t === ';' || t === ',')) { out.push(')'.repeat(closers)); closers = 0; }
    if (inputs.has(t) && out.at(-1) !== '.') { out.push(`fl_h(${t})`); continue; }
    if (t === 'gl_FragCoord') { out.push(es3 ? '(gl_FragCoord+fl_off)' : 'fl_h(gl_FragCoord+fl_off)'); continue; }
    if (/^(fract|sin|cos|floor)$/.test(t) && !constant) {
      let j = i + 1;
      while (blank(tokens[j])) j++;
      if (tokens[j] === '(') { let d = 0, k = j; do { if (tokens[k] === '(') d++; if (tokens[k] === ')') d--; k++; } while (d); tokens[k - 1] = '))'; tokens[j] = '(fl_h('; }
    }
    if (t === 'return' && !constant) { let j = i + 1; while (blank(tokens[j])) j++; if (tokens[j] !== ';') { out.push('return fl_h('); closers = 1; continue; } }
    if (paren === 0 && !constant && !closers && /^([-+*/]?=)$/.test(t)) {
      const left = out.slice(statement).join('').trim(), target = left.match(/(\w+)\s*(?:[.[][^=]*)?$/)?.[1];
      if (target && !sharp.has(target) && !/\bhighp\b/.test(left)) {
        out.push(t === '=' ? '=fl_h(' : `=fl_h(${left}${t[0]}(`);
        closers = t === '=' ? 1 : 2;
        continue;
      }
    }
    out.push(t);
    if (paren === 0 && /^[;{},]$/.test(t)) { statement = out.length; if (t !== ',') constant = false; }
  }
  return graft(out.join(''), lib);
}

const count = (tokens, name) => tokens.filter(t => t === name).length;

/** Cheaper versions of the shader to try: shorter loops, and each function skipped. */
export function variants(shader) {
  const bare = uncomment(shader.text), out = [];
  const line = index => where(shader, lineAt(bare, index));
  const constants = new Map();
  for (const m of bare.matchAll(/#define[ \t]+(\w+)[ \t]+(\d+)[ \t]*(?=\n|$)|\bconst\s+int\s+(\w+)\s*=\s*(\d+)\s*;/g)) constants.set(m[1] ?? m[3], { value: Number(m[2] ?? m[4]), at: m.index + m[0].lastIndexOf(m[2] ?? m[4]) });
  const seen = new Set();
  for (const m of bare.matchAll(/\bfor\s*\(([^;]*);([^;]*?)(<=?)\s*(\w+|\d+\.?\d*)\s*;/g)) {
    const bound = m[4], known = constants.get(bound), value = known?.value ?? Number(bound);
    if (!(value >= 2) || (known && seen.has(bound))) continue;
    seen.add(bound);
    const at = known ? known.at : m.index + m[0].lastIndexOf(bound), width = known ? String(value).length : bound.length;
    for (const next of new Set([value > 8 ? Math.round(value * 0.75) : value - 1, Math.round(value / 2)])) {
      if (next < 1 || next >= value) continue;
      const written = !known && bound.includes('.') ? next.toFixed(1) : String(next);
      out.push({ kind: 'loop', label: `${known ? `${bound} ` : 'loop '}${value} to ${next}`, at: line(known ? known.at : m.index), text: bare.slice(0, at) + written + bare.slice(at + width) });
    }
  }
  const tokens = bare.match(TOKEN), defs = functions(tokens);
  for (const f of defs) {
    if (!/^(float|vec[234])$/.test(f.type) || f.name.startsWith('fl_') || /\b(out|inout)\b/.test(f.params) || count(tokens, f.name) < 2) continue;
    const at = tokens.slice(0, f.open).join('').length;
    // A function that maps a value to the same type passes it through. A constant there would let the compiler delete everything upstream.
    const through = f.params.split(',').map(p => p.trim().match(/^(?:in\s+|const\s+|highp\s+|mediump\s+|lowp\s+)*(float|vec[234])\s+(\w+)$/)).find(p => p?.[1] === f.type)?.[2];
    out.push({ kind: 'function', label: `without ${f.name}()`, at: line(at), text: [...tokens.slice(0, f.open), `{ return ${through ?? `${f.type}(.5)`}; }`, ...tokens.slice(f.close + 1)].join('') });
  }
  return out;
}

/** What each uniform should be fed, from its name and type, then the host's values, then a visible guess. */
export function plan(shader, active, sets = {}) {
  const bare = uncomment(shader.text), guessed = [], out = [];
  for (const u of active) {
    if (/^fl_/.test(u.name)) continue;
    const name = u.name.replace(/\[0\]$/, ''), n = { float: 1, int: 1, bool: 1, uint: 1, vec2: 2, vec3: 3, vec4: 4, ivec2: 2, ivec3: 3, ivec4: 4, mat2: 4, mat3: 9, mat4: 16 }[u.type] ?? 1;
    const item = { ...u, name: u.name, n }, set = sets[name] ?? sets[name.split('.').pop()];
    const key = name.split('.').pop().replace(/^(u_|u(?=[A-Z])|i(?=[A-Z]))/, '').toLowerCase().replace(/_/g, '');
    const scalar = n === 1 && !/sampler/.test(u.type);
    const role = (kind, more = {}) => out.push({ ...item, kind, ...more });
    if (set !== undefined) {
      const live = String(set).match(/^(time|res|mouse|dpr|frame)(?:\*([\d.]+))?$/);
      if (live) role(live[1], { scale: Number(live[2] ?? 1) });
      else if (/sampler/.test(u.type)) role('image', { path: resolve(set) });
      else role('value', { value: parseValue(set, u, n, name) });
    } else if (/sampler/.test(u.type)) { role('image'); if (!/^iChannel/.test(name) || new RegExp(`\\b${name}\\b`).test(bare.replace(/uniform[^;]*;/g, ''))) guessed.push(`${name} = a test picture`); }
    else if (/^mat/.test(u.type)) role('value', { value: Array.from({ length: n * u.size }, (_, i) => (i % n) % (Math.sqrt(n) + 1) === 0 ? 1 : 0) });
    else if (scalar && /^(time|t|globaltime|elapsed|elapsedtime|seconds|clock|now)$/.test(key)) role('time', { scale: 1 });
    else if (scalar && /^(timems|ms|millis|milliseconds)$/.test(key)) role('time', { scale: 1000 });
    else if (scalar && /^(frame|framecount)$/.test(key)) role('frame', { scale: 1 });
    else if (scalar && /^(dpr|pixelratio|devicepixelratio)$/.test(key)) role('dpr', { scale: 1 });
    else if (scalar && /^(aspect|aspectratio)$/.test(key)) role('aspect');
    else if (n >= 2 && /^(resolution|res|size|viewport|viewportsize|canvassize|screensize|screen|dimensions|canvas)$/.test(key)) role('res', { scale: 1 });
    else if (scalar && /^(width|height)$/.test(key)) role(key);
    else if (n >= 2 && /^(mouse|pointer|cursor|mousepos|mouseposition|pointerpos)$/.test(key)) {
      const pixels = name === 'iMouse' || new RegExp(`${name}(\\.xy)?\\s*/\\s*\\w*[rR]es`).test(bare);
      role(name === 'iMouse' ? 'value' : 'mouse', name === 'iMouse' ? { value: [0, 0, 0, 0] } : { pixels });
      if (name !== 'iMouse') guessed.push(`${name} = the centre, in ${pixels ? 'pixels' : '0..1'}`);
    } else if (name === 'iTimeDelta') role('value', { value: [1 / 60] });
    else if (name === 'iFrameRate') role('value', { value: [60] });
    else if (name === 'iDate') role('value', { value: [2026, 0, 1, 43200] });
    else if (/^i(SampleRate|Channel)/.test(name)) role('value', { value: Array(n * u.size).fill(name === 'iSampleRate' ? 44100 : 256) });
    else if (name in shader.values) role('value', { value: parseValue(shader.values[name], u, n, name) });
    else {
      const inks = [[.13, .28, .75], [.95, .45, .2], [.98, .85, .55], [.1, .6, .55], [.6, .2, .6]];
      const colour = n >= 3 && /col|tint|ink|hue|palette|bg|background|foreground|^[abc]$|stop/.test(key);
      const value = Array.from({ length: u.size }, (_, i) => colour ? [...inks[(out.length + i) % 5], 1].slice(0, n) : Array(n).fill(1)).flat();
      role('value', { value });
      guessed.push(`${name} = ${value.slice(0, 4).join(',')}${value.length > 4 ? ',...' : ''}`);
    }
  }
  const missing = [...bare.matchAll(/\buniform\s+(?:\w+p\s+)?\w+\s+([^;]+);/g)].flatMap(m => m[1].split(',').map(s => s.trim().replace(/\[.*/, ''))).filter(n => !SHADERTOY.some(s => s.split(' ')[1].replace(/\[.*/, '') === n) && !/^(cameraPosition|viewMatrix|isOrthographic)$/.test(n) && !active.some(a => a.name.split(/[[.]/)[0] === n));
  const unknown = Object.keys(sets).filter(s => !active.some(a => a.name.replace(/\[0\]$/, '') === s || a.name.split('.').pop() === s) && !missing.includes(s));
  return { uniforms: out, guessed, unused: missing, unknown };
}

function parseValue(value, u, n, name) {
  let list;
  if (Array.isArray(value)) list = value.map(Number);
  else if (typeof value === 'number') list = [value];
  else if (typeof value === 'boolean') list = [value ? 1 : 0];
  else list = String(value).split(',').flatMap(v => {
    v = v.trim();
    if (/^(true|false)$/.test(v)) return [v === 'true' ? 1 : 0];
    if (!v.startsWith('#')) return [Number(v)];
    const hex = v.length < 6 ? [...v.slice(1)].map(c => c + c).join('') : v.slice(1);
    return [...hex.match(/../g).map(h => parseInt(h, 16) / 255), 1].slice(0, n);
  });
  if (list.length === 1 && n > 1) list = Array(n * u.size).fill(list[0]);
  if (list.some(x => !Number.isFinite(x)) || list.length % n || list.length > n * u.size) throw new Fail(`--set ${name}: expected ${n * u.size} number${n * u.size > 1 ? 's' : ''} or a #hex colour for ${u.type}${u.size > 1 ? `[${u.size}]` : ''}, got "${value}".`, 2);
  return list;
}

/** Declarations the made-up vertex shader must feed. */
export function varyings(shader) {
  const words = shader.gl === 2 ? 'in|varying' : 'varying';
  let depth = 0, top = '';
  for (const t of uncomment(shader.text).replace(/^\s*#.*$/gm, '').match(TOKEN) ?? []) { if (t === '{' || t === '(') depth++; if (!depth) top += t; if (t === '}' || t === ')') depth--; }
  return [...top.matchAll(new RegExp(`(?:^|[;\\s])((?:flat|smooth|centroid)\\s+)?(?:${words})\\s+(?:\\w+p\\s+)?(float|vec[234]|int|ivec[234])\\s+([\\w\\s,]+);`, 'g'))].flatMap(([, how = '', type, names]) => names.split(',').map(n => ({ how: how.trim(), type, name: n.trim() })));
}

export function madeUpVertex(shader) {
  const list = varyings(shader), v3 = shader.gl === 2;
  const feed = v => {
    if (/^i/.test(v.type)) return `${v.type}(0)`;
    if (/normal/i.test(v.name) && v.type === 'vec3') return 'vec3(0.,0.,1.)';
    const spot = /pos|ndc|clip|world|screen/i.test(v.name) ? 'fl_p' : '(fl_p*.5+.5)';
    return { float: `${spot}.x`, vec2: spot, vec3: `vec3(${spot},0.)`, vec4: `vec4(${spot},0.,1.)` }[v.type];
  };
  return { text: `${v3 ? '#version 300 es\n' : ''}precision highp float;\n${v3 ? 'in' : 'attribute'} vec2 fl_p; uniform vec2 fl_shift;\n${list.map(v => `${v.how} ${v3 ? 'out' : 'varying'} ${v.type} ${v.name};`).join('\n')}\nvoid main(){ ${list.map(v => `${v.name} = ${feed(v)};`).join(' ')} gl_Position = vec4(fl_p + fl_shift, 0., 1.); }`, list };
}

export function ownVertex(shader) {
  if (!shader.vertex) return null;
  const text = uncomment(shader.vertex);
  return `${text.replace(/\bvoid(\s+)main(\s*)\(\s*(void)?\s*\)/, 'uniform highp vec2 fl_shift; void$1fl_main$2()')}\nvoid main(){ fl_main(); gl_Position.xy += fl_shift * gl_Position.w; }`;
}
