// Run: node --test skills/flow/tests/flow-shader/shader.test.mjs
// Planted faults must be found, clean shaders must stay quiet, and every recipe in the docs must work.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from '../../skills/flow-shader/scripts/chrome.mjs';
import { explain, guarded, halved, loadShader, plan, uncomment, variants } from '../../skills/flow-shader/scripts/source.mjs';

const skill = fileURLToPath(new URL('../../skills/flow-shader/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'shader test ')); // the space is deliberate
after(() => rmSync(dir, { recursive: true, force: true }));
let chrome = true;
try { findChrome(); } catch { chrome = false; }

const put = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
const run = (args, env = {}) => new Promise(ok => execFile(process.execPath, [join(skill, 'scripts/shader.mjs'), ...args], { env: { ...process.env, ...env }, maxBuffer: 1e8 }, (error, stdout, stderr) => ok({ code: error?.code ?? 0, stdout, stderr, json: (() => { try { return JSON.parse(stdout); } catch { return null; } })() })));

const HEAD = 'precision highp float;\nuniform vec2 u_resolution;\nuniform float u_time;\n';
const HASH = 'float hash12(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}\n';
const NOISE = `${HASH}float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+1.),f.x),f.y);}\n`;
const UV = 'vec2 uv = (gl_FragCoord.xy - .5*u_resolution)/u_resolution.y;';
const DITHER = '+(hash12(gl_FragCoord.xy)-.5)/255.';
const clouds = octaves => `${HEAD}${NOISE}void main(){ ${UV}\n float s=0.,a=.5; vec2 p=uv*4.+sin(u_time*.3);\n for(int i=0;i<${octaves};i++){ s+=a*noise(p); p=p*2.03+7.1; a*=.5; }\n gl_FragColor=vec4(vec3(s)${DITHER},1.); }`;

describe('reading source', () => {
  test('finds a shader in TypeScript, with imports, interpolation and true line numbers', () => {
    put('noise.ts', `export const NOISE = \`\n${NOISE}\`;`);
    const file = put('hero.ts', `import { NOISE as N } from './noise';\nconst STEPS = 4; const re = /["'\`]/;\nexport const frag: string = /* glsl */ \`#version 300 es\nprecision highp float;\nuniform float uTime;\nout vec4 o;\n\${N}\nvoid main(){\n  o = vec4(noise(gl_FragCoord.xy) * \${STEPS.toFixed(1)});\n}\`;`);
    const s = loadShader(file);
    assert.equal(s.gl, 2);
    assert.match(s.text, /\* 4\.0\)/);
    const line = s.text.split('\n').findIndex(l => /o = vec4/.test(l));
    assert.deepEqual([s.map[line].file, s.map[line].line], [file, 9]);
    assert.match(s.map[s.text.split('\n').findIndex(l => /float noise/.test(l))].file, /noise\.ts$/);
  });
  test('asks which one when a file holds several, and for values it cannot work out', () => {
    const two = put('two.js', `const a = \`void main(){ gl_FragColor = vec4(1.); }\`; const b = \`void main(){ gl_FragColor = vec4(0.); }\`;`);
    assert.throws(() => loadShader(two), /--pick/);
    assert.match(loadShader(two, { pick: 'b' }).text, /vec4\(0\.\)/);
    const built = put('built.js', 'const a = `void main(){ ${make()} gl_FragColor = vec4(1.); }`;');
    assert.throws(() => loadShader(built), /--sub/);
    assert.ok(loadShader(built, { subs: { 'make()': 'int i = 1;' } }));
  });
  test('reads HTML script blocks, three.js materials, includes and Shadertoy', () => {
    assert.equal(loadShader(put('a.html', '<script type="x-shader/x-fragment" id="g">\nvoid main(){ gl_FragColor = vec4(1.); }</script>')).map[1].line, 2);
    const three = loadShader(put('b.js', `import * as THREE from 'three'; new THREE.ShaderMaterial({ uniforms: { uSpeed: { value: 0.4 }, uTint: { value: new THREE.Color('#ff0000') } }, fragmentShader: \`uniform float uSpeed; void main(){ gl_FragColor = vec4(uSpeed); }\` });`));
    assert.deepEqual([three.gl, three.values.uSpeed, three.values.uTint], [2, .4, '#ff0000']);
    writeFileSync(join(dir, 'part.glsl'), 'float one(){ return 1.; }');
    assert.match(loadShader(put('c.frag', '#include "./part.glsl"\nvoid main(){ gl_FragColor = vec4(one()); }')).text, /float one/);
    assert.equal(loadShader(put('d.glsl', 'void mainImage(out vec4 c, in vec2 p){ c = vec4(iTime); }')).gl, 2);
  });
  test('names uniforms by role and says what it guessed', () => {
    const s = loadShader(put('u.frag', `${HEAD}uniform vec3 uColor; uniform float uGhost; void main(){ gl_FragColor = vec4(uColor*u_time*u_resolution.x,1.); }`));
    const p = plan(s, [{ name: 'u_time', type: 'float', size: 1 }, { name: 'u_resolution', type: 'vec2', size: 1 }, { name: 'uColor', type: 'vec3', size: 1 }], {});
    assert.deepEqual(p.uniforms.map(u => u.kind), ['time', 'res', 'value']);
    assert.match(p.guessed.join(), /uColor/);
    assert.deepEqual(p.unused, ['uGhost']);
    assert.deepEqual(plan(s, [{ name: 'uColor', type: 'vec3', size: 1 }], { uColor: '#f00' }).uniforms[0].value, [1, 0, 0]);
    assert.throws(() => plan(s, [{ name: 'uColor', type: 'vec3', size: 1 }], { uColor: '1,2' }), /expected 3/);
  });
  test('points at the token a compiler error names', () => {
    const s = loadShader(put('e.frag', 'void main(){\n  float a = spede;\n  gl_FragColor = vec4(a);\n}'));
    const lines = explain(s, "ERROR: 0:2: 'spede' : undeclared identifier\n").split('\n');
    assert.match(lines[0], /e\.frag:2/);
    assert.equal(lines[2].indexOf('^'), lines[1].indexOf('spede'));
  });
  test('rewrites leave comments, constants and highp code alone', () => {
    assert.equal(uncomment('a/*x\ny*/b//c').length, 'a/*x\ny*/b//c'.length);
    assert.match(guarded('precision highp float; void main(){ const float k = sqrt(2.); gl_FragColor = vec4(pow(k, 2.)); }'), /k = sqrt\(2\.\).*fl_pow\(1\., ?k/);
    assert.equal(halved('precision highp float; void main(){ gl_FragColor = vec4(1.); }'), null);
    assert.deepEqual(variants(loadShader(put('v.frag', clouds(6)))).filter(v => v.kind === 'loop').map(v => v.label), ['loop 6 to 5', 'loop 6 to 3']);
  });
});

// name: [shader body, what check must say, extra arguments]
const BROKEN = {
  'pow of a negative': [`${HEAD}void main(){ ${UV}\n gl_FragColor=vec4(vec3(clamp(pow(sin(uv.x*10.+u_time),1.5),0.,1.)),1.); }`, /pow\(\) of a negative number at .*:5/],
  'hard edge': [`${HEAD}void main(){ ${UV} gl_FragColor=vec4(vec3(step(length(uv),.3+.02*sin(u_time))),1.); }`, /jagged edges/],
  moire: [`${HEAD}void main(){ ${UV} gl_FragColor=vec4(vec3(.5+.5*sin(dot(uv,uv)*900.-u_time)),1.); }`, /jagged edges/],
  banding: [`${HEAD}void main(){ ${UV} gl_FragColor=vec4(mix(vec3(.02,.03,.08),vec3(.08,.07,.16),uv.y+.1*sin(u_time)),1.); }`, /PROBLEM banding|banding: .* dark tones/],
  'grows with time': [`${HEAD}${HASH}void main(){ ${UV} gl_FragColor=vec4(vec3(.5+.5*sin(uv.x*(4.+u_time*.2)))${DITHER},1.); }`, /after 1 hour/],
  'mediump hash': [`precision mediump float;\nuniform vec2 u_resolution; uniform float u_time;\nfloat h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }\nvoid main(){ vec2 uv=gl_FragCoord.xy/u_resolution.y; vec2 i=floor(uv*6.+sin(u_time)); gl_FragColor=vec4(vec3(h(i)),1.); }`, /asks for mediump/],
  black: [`${HEAD}void main(){ gl_FragColor=vec4(0.,0.,0.,1.); }`, /same colour, #000000/],
  'loop jump': [`${HEAD}${HASH}void main(){ ${UV} gl_FragColor=vec4(vec3(.5+.4*sin(uv.x*8.+u_time*1.9))${DITHER},1.); }`, /the loop jumps/, ['--loop', '4']],
  'loop bounce': [`${HEAD}${HASH}void main(){ ${UV} float k=fract(u_time/4.); gl_FragColor=vec4(vec3(.5+.4*sin(uv.x*8.+k*(1.-k)*8.))${DITHER},1.); }`, /changes speed or direction/, ['--loop', '4']],
};
const CLEAN = {
  clouds: [clouds(6)],
  'soft ring': [`#extension GL_OES_standard_derivatives : enable\n${HEAD}void main(){ ${UV} float d=abs(length(uv)-.3-.05*sin(u_time))-.004,w=fwidth(d); gl_FragColor=vec4(mix(vec3(.1,.2,.6),vec3(.96),smoothstep(-w,w,d)),1.); }`],
  loop: [`${HEAD}${HASH}void main(){ ${UV} gl_FragColor=vec4(vec3(.5+.4*sin(uv.x*8.+u_time*6.2831853/4.))${DITHER},1.); }`, ['--loop', '4']],
  premultiplied: [`${HEAD}void main(){ ${UV} float a=smoothstep(.4,.1,length(uv)+.02*sin(u_time)); gl_FragColor=vec4(vec3(1.,.5,.2)*a,a); }`],
  grain: [`${HEAD}${HASH}void main(){ ${UV} gl_FragColor=vec4(mix(vec3(.1,.12,.2),vec3(.8,.5,.4),uv.y+.5+.05*sin(u_time))+(hash12(gl_FragCoord.xy+mod(floor(u_time*24.),64.))-.5)*.12,1.); }`],
};

describe('measuring', { skip: !chrome && 'no Chromium browser', concurrency: 5 }, () => {
  for (const [name, [text, says, extra = []]] of Object.entries(BROKEN)) test(`finds ${name}`, async () => {
    const r = await run(['check', put(`broken ${name}.frag`, text), '--json', '--out', join(dir, `${name}.png`), ...extra]);
    assert.equal(r.code, 4, r.stderr || r.stdout.slice(0, 400));
    assert.match(r.json.found.map(f => f.text).join('\n'), says);
  });
  for (const [name, [text, extra = []]] of Object.entries(CLEAN)) test(`stays quiet on ${name}`, async () => {
    const r = await run(['check', put(`clean ${name}.frag`, text), '--json', ...extra]);
    assert.equal(r.code, 0, r.stdout.slice(0, 600) + r.stderr);
    assert.deepEqual(r.json.found.filter(f => f.level === 'PROBLEM'), []);
  });
  test('look writes a sheet, and a compile error names the line', async () => {
    const good = await run(['look', put('good.frag', clouds(4)), '--out', join(dir, 'new folder/look.png')]);
    assert.equal(good.code, 0, good.stderr);
    assert.ok(existsSync(join(dir, 'new folder/look.png')));
    const bad = await run(['look', put('bad.frag', `${HEAD}void main(){\n  gl_FragColor = vec4(colr, 1.);\n}`)]);
    assert.equal(bad.code, 4);
    assert.match(bad.stderr, /bad\.frag:5: 'colr'[\s\S]*\^{4}/);
  });
  test('bad commands exit 2 without starting a browser', async () => {
    for (const args of [['look'], ['frob', 'x'], ['look', join(dir, 'none.frag')], ['look', put('empty.frag', '')], ['look', put('ok.frag', clouds(2)), '--bogus', '1']]) assert.equal((await run(args)).code, 2, args.join(' '));
  });
  test('grab saves what a page runs, with its uniform values', async () => {
    const page = put('page.html', `<canvas id=c></canvas><script>const g=c.getContext('webgl'),m=(t,s)=>{const h=g.createShader(t);g.shaderSource(h,s);g.compileShader(h);return h},p=g.createProgram();g.attachShader(p,m(g.VERTEX_SHADER,'attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}'));g.attachShader(p,m(g.FRAGMENT_SHADER,['precision highp float;','uniform float uGain;','void main(){gl_FragColor=vec4(uGain);}'].join('\\n')));g.linkProgram(p);g.useProgram(p);g.uniform1f(g.getUniformLocation(p,'uGain'),.25);g.drawArrays(g.TRIANGLES,0,3);</script>`);
    const r = await run(['grab', page, '--out', join(dir, 'grab'), '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.shaders[0].uniforms, { uGain: [.25] });
    assert.deepEqual(loadShader(join(dir, 'grab/1.frag')).values, { uGain: [.25] });
  });
});

describe('comparing', { skip: !chrome && 'no Chromium browser' }, () => {
  test('identical shaders: same picture, no winner', async () => {
    const a = put('a.frag', clouds(6)), r = await run(['compare', a, put('a2.frag', clouds(6)), '--json']);
    assert.equal(r.json.picture, 'identical');
    assert.equal(r.json.speed, 'too close to call');
  });
  test('fewer octaves: visible, and cheaper on a real GPU', async () => {
    const r = await run(['compare', put('a.frag', clouds(6)), put('b.frag', clouds(2)), '--json', '--out', join(dir, 'cmp.png')]);
    assert.equal(r.code, 4);
    assert.equal(r.json.picture, 'visible change');
    if (!/swiftshader|llvmpipe/i.test(r.json.gpu)) assert.equal(r.json.speed, 'cheaper');
  });
  test('one file is compared with git HEAD', { skip: process.platform === 'win32' }, async () => {
    // A stand-in git, so the test never writes to a repository.
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'head.txt'), clouds(3));
    writeFileSync(join(dir, 'bin/git'), `#!/bin/sh\ncat "${join(dir, 'head.txt')}"\n`);
    chmodSync(join(dir, 'bin/git'), 0o755);
    const r = await run(['compare', put('edited.frag', clouds(6)), '--json', '--out', join(dir, 'g.png')], { PATH: `${join(dir, 'bin')}:${process.env.PATH}` });
    assert.equal(r.json?.picture, 'visible change', r.stderr);
  });
});

describe('the recipes work', { skip: !chrome && 'no Chromium browser' }, () => {
  const text = readFileSync(join(skill, 'references/recipes.md'), 'utf8');
  const glsl = [...text.matchAll(/```glsl\n([\s\S]*?)```/g)].map(m => m[1]), js = text.match(/```js\n([\s\S]*?)```/)[1];
  test('GLSL blocks compile together and pass check', async () => {
    const shader = `#extension GL_OES_standard_derivatives : enable\n${HEAD}${glsl.join('\n').replace('texture2D(u_noise, (i + f + .5) / 256.).r', 'texture2D(u_noise, (i + f + .5) / 512.).r')}\nvoid main(){ ${UV}\n vec3 c=mix(toLinear(vec3(.1,.15,.4)),toLinear(vec3(.95,.6,.4)),noise(uv*5.+orbit(u_time,12.,1.5)));\n c=mix(c,vec3(1.),line(length(uv)-.3,.003)); c=mix(c,vec3(.02),fill(length(uv-vec2(.5,.2))-.1)*.8); c=mix(c,vec3(.7),stripes(pow(max(uv.x+.9,0.),6.)*4.)*.3*fill(uv.y+.3));\n gl_FragColor=vec4(dither(toSrgb(c)),1.); }`;
    const r = await run(['check', put('recipes.frag', shader), '--json', '--loop', '12', '--out', join(dir, 'recipes.png')]);
    assert.equal(r.code, 0, r.stdout.slice(0, 900) + r.stderr);
  });
  test('the canvas snippet runs, stops offscreen, and holds still for reduced motion', async () => {
    const page = put('mount.html', `<body style="margin:0"><canvas id=c style="display:block;width:300px;height:200px"></canvas><div style="height:3000px"></div><script type=module>${js.replace('export function', 'function')}
      window.n = 0; window.t = []; window.stop = mount(c, gl => (w, h, s) => { n++; t.push(s); window.size = [w, h]; }, { still: 7 });</script>`);
    const browser = await launch({ args: process.env.SHADER_SOFTWARE ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] });
    try {
      const nap = ms => new Promise(r => setTimeout(r, ms));
      const p = await browser.page({ width: 800, height: 600, dpr: 3 });
      await p.goto(page, { settle: 600 });
      for (let i = 0; i < 40 && !(await p.eval(() => window.n) > 5); i++) await nap(250);
      assert.ok(await p.eval(() => window.n) > 5);
      assert.deepEqual(await p.eval(() => window.size), [450, 300]);
      await p.eval(() => scrollTo(0, 2000)); await nap(300);
      const paused = await p.eval(() => window.n); await nap(300);
      assert.equal(await p.eval(() => window.n), paused);
      const q = await browser.page({ width: 800, height: 600, reducedMotion: true });
      await q.goto(page, { settle: 600 });
      assert.ok(await q.eval(() => window.n) <= 3);
      assert.deepEqual(await q.eval(() => [...new Set(window.t)]), [7]);
    } finally { browser.close(); }
  });
});
