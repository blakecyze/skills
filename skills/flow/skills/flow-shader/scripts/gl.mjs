// Runs inside the page. Installs window.fl: compile, draw, measure pixels, time the GPU.

export function runtime() {
  const contexts = {}, programs = new Map(), kept = new Map();
  const UNIFORM = { 5126: ['float', '1f'], 35664: ['vec2', '2f'], 35665: ['vec3', '3f'], 35666: ['vec4', '4f'], 5124: ['int', '1i'], 5125: ['uint', '1ui'], 35670: ['bool', '1i'], 35667: ['ivec2', '2i'], 35668: ['ivec3', '3i'], 35669: ['ivec4', '4i'],
    35674: ['mat2', 'm2'], 35675: ['mat3', 'm3'], 35676: ['mat4', 'm4'], 35678: ['sampler2D', 'tex'], 35680: ['samplerCube', 'cube'], 35679: ['sampler3D', 'none'] };

  function context(v) {
    if (contexts[v]) return contexts[v];
    const gl = document.createElement('canvas').getContext(v === 2 ? 'webgl2' : 'webgl', { powerPreference: 'high-performance', antialias: false });
    if (!gl) throw new Error(`NO_WEBGL${v}`);
    for (const e of ['EXT_color_buffer_float', 'WEBGL_color_buffer_float', 'OES_texture_float', 'OES_standard_derivatives', 'EXT_shader_texture_lod', 'OES_texture_float_linear']) gl.getExtension(e);
    const info = gl.getExtension('WEBGL_debug_renderer_info'), renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const t2 = gl.getExtension('EXT_disjoint_timer_query_webgl2'), t1 = gl.getExtension('EXT_disjoint_timer_query');
    const timer = t2 ? { make: () => gl.createQuery(), begin: q => gl.beginQuery(t2.TIME_ELAPSED_EXT, q), end: () => gl.endQuery(t2.TIME_ELAPSED_EXT), ready: q => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE), read: q => gl.getQueryParameter(q, gl.QUERY_RESULT), bad: () => gl.getParameter(t2.GPU_DISJOINT_EXT) }
      : t1 ? { make: () => t1.createQueryEXT(), begin: q => t1.beginQueryEXT(t1.TIME_ELAPSED_EXT, q), end: () => t1.endQueryEXT(t1.TIME_ELAPSED_EXT), ready: q => t1.getQueryObjectEXT(q, t1.QUERY_RESULT_AVAILABLE_EXT), read: q => t1.getQueryObjectEXT(q, t1.QUERY_RESULT_EXT), bad: () => gl.getParameter(t1.GPU_DISJOINT_EXT) } : null;
    const quad = gl.createBuffer(), targets = new Map(), textures = new Map();
    const software = /swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer);
    return contexts[v] = { v, gl, renderer, timer: software ? null : timer, quad, targets, textures, software };
  }

  function target(c, w, h, float) {
    const key = `${w}x${h}${float ? 'f' : ''}`, { gl } = c;
    if (!c.targets.has(key)) {
      const texture = gl.createTexture(), frame = gl.createFramebuffer();
      gl.activeTexture(gl.TEXTURE0 + 15);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, c.v === 2 ? (float ? gl.RGBA32F : gl.RGBA8) : gl.RGBA, w, h, 0, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, null);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('This browser cannot render to a float texture.');
      c.targets.set(key, { frame, texture });
    }
    return c.targets.get(key);
  }

  /** Compiles a program under an id. Returns the driver's log when it fails. */
  function compile(id, v, frag, vert) {
    const c = context(v), { gl } = c, make = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    const f = make(gl.FRAGMENT_SHADER, frag), g = make(gl.VERTEX_SHADER, vert);
    const fragLog = gl.getShaderInfoLog(f) ?? '';
    if (!gl.getShaderParameter(f, gl.COMPILE_STATUS)) return { ok: false, stage: 'fragment', log: fragLog || 'The compiler gave no message.' };
    if (!gl.getShaderParameter(g, gl.COMPILE_STATUS)) return { ok: false, stage: 'vertex', log: gl.getShaderInfoLog(g) };
    const p = gl.createProgram();
    gl.attachShader(p, f); gl.attachShader(p, g); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return { ok: false, stage: 'link', log: gl.getProgramInfoLog(p) };
    const list = (n, get) => Array.from({ length: gl.getProgramParameter(p, n) }, (_, i) => get.call(gl, p, i)).filter(Boolean);
    const uniforms = list(gl.ACTIVE_UNIFORMS, gl.getActiveUniform).map(u => ({ name: u.name, size: u.size, type: UNIFORM[u.type]?.[0] ?? `0x${u.type.toString(16)}`, set: UNIFORM[u.type]?.[1] ?? 'none' }));
    const attributes = list(gl.ACTIVE_ATTRIBUTES, gl.getActiveAttrib).filter(a => !/^gl_/.test(a.name)).map(a => ({ name: a.name, at: gl.getAttribLocation(p, a.name), size: { 5126: 1, 35664: 2, 35665: 3, 35666: 4 }[a.type] ?? 1 }));
    programs.set(id, { c, p, attributes, at: Object.fromEntries(uniforms.map(u => [u.name, gl.getUniformLocation(p, u.name)])), plan: [], zeroOne: /\*\s*2(\.0*)?\s*-\s*(1|vec2\(1)/.test(vert) });
    return { ok: true, log: fragLog, uniforms };
  }

  /** Attributes are oversized so that moving the sample point never uncovers an edge. */
  function feed(P) {
    const { gl, quad } = P.c, k = 1.25;
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    const corners = [[-k, -k], [k, -k], [-k, k], [-k, k], [k, -k], [k, k]];
    const rows = corners.flatMap(([x, y]) => P.attributes.flatMap(a => {
      const unit = /uv|tex/i.test(a.name) || (P.zeroOne && a.size === 2), spot = unit ? [x / 2 + .5, y / 2 + .5] : [x, y];
      return (/normal/i.test(a.name) ? [0, 0, 1, 0] : [...spot, 0, 1]).slice(0, a.size);
    }));
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows), gl.STREAM_DRAW);
    const stride = P.attributes.reduce((s, a) => s + a.size, 0) * 4;
    let offset = 0;
    for (const a of P.attributes) { gl.enableVertexAttribArray(a.at); gl.vertexAttribPointer(a.at, a.size, gl.FLOAT, false, stride, offset); offset += a.size * 4; }
    return P.attributes.length ? 6 : 3;
  }

  function setAll(P, { w, h, t = 0, off = [0, 0], dpr = 1, mouse = [.5, .5] }) {
    const { gl } = P.c;
    let unit = 0;
    for (const u of P.plan) {
      const at = P.at[u.name];
      if (!at) continue;
      if (u.kind === 'image') {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(u.set === 'cube' ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, P.c.textures.get(u.set === 'cube' ? 'cube' : u.path ?? 'test'));
        gl.uniform1i(at, unit++);
        continue;
      }
      const s = u.scale ?? 1;
      const v = u.kind === 'time' ? [t * s] : u.kind === 'frame' ? [Math.floor(t * 60) * s] : u.kind === 'res' ? [w * s, h * s, u.n === 4 ? 1 / w : 1, 1 / h].slice(0, u.n) : u.kind === 'dpr' ? [dpr * s] : u.kind === 'aspect' ? [w / h]
        : u.kind === 'width' ? [w] : u.kind === 'height' ? [h] : u.kind === 'mouse' ? [u.pixels ? mouse[0] * w : mouse[0], u.pixels ? mouse[1] * h : mouse[1], 0, 0].slice(0, u.n) : u.value;
      if (u.set[0] === 'm') gl[`uniformMatrix${u.set[1]}fv`](at, false, v); else if (u.set !== 'none') gl[`uniform${u.set}v`](at, v);
    }
    if (P.at.fl_off) gl.uniform4f(P.at.fl_off, off[0], off[1], 0, 0);
    if (P.at.fl_shift) gl.uniform2f(P.at.fl_shift, -2 * off[0] / w, -2 * off[1] / h);
  }

  function draw(id, view) {
    const P = programs.get(id), { gl } = P.c, { w, h, float = true } = view;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target(P.c, w, h, float).frame);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(P.p);
    const n = feed(P);
    setAll(P, view);
    gl.drawArrays(gl.TRIANGLES, 0, n);
    const out = float ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, out);
    if (gl.isContextLost()) throw new Error('GPU_RESET');
    return out;
  }

  /** Average of n x n sample points inside each pixel, after clamping each one as the screen would. */
  function supersampled(id, view, n = 4) {
    const sum = new Float32Array(view.w * view.h * 4);
    for (let j = 0; j < n * n; j++) {
      const a = draw(id, { ...view, off: [(j % n + .5) / n - .5, (Math.floor(j / n) + .5) / n - .5] });
      for (let i = 0; i < sum.length; i++) sum[i] += clean(a[i]);
    }
    for (let i = 0; i < sum.length; i++) sum[i] /= n * n;
    return sum;
  }

  const clean = v => v > 0 ? (v < 1 ? v : 1) : 0;
  const luma = (a, i) => .299 * clean(a[i]) + .587 * clean(a[i + 1]) + .114 * clean(a[i + 2]);
  const lumas = a => { const out = new Float32Array(a.length / 4); for (let i = 0; i < out.length; i++) out[i] = luma(a, i * 4); return out; };
  const gap = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(clean(a[i]) - clean(b[i])); return s / a.length; };

  /** Pixels to a data URL. Transparent output is shown over a checkerboard, as a page would blend it. */
  function picture(a, w, h, { crop, zoom = 1, straight = false, gain = 1, marks, smooth = false } = {}) {
    const [x0, y0, cw, ch] = crop ?? [0, 0, w, h], canvas = new OffscreenCanvas(Math.round(cw * zoom), Math.round(ch * zoom)), flat = new OffscreenCanvas(cw, ch), image = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const from = ((h - 1 - y - y0) * w + x + x0) * 4, to = (y * cw + x) * 4, alpha = clean(a[from + 3]);
      const back = ((x + x0) >> 3) + ((y + y0) >> 3) & 1 ? .8 : .6;
      for (let k = 0; k < 3; k++) image.data[to + k] = Math.round(255 * clean((straight ? clean(a[from + k]) * alpha : clean(a[from + k])) * gain + (1 - alpha) * back));
      if (![0, 1, 2, 3].every(k => Number.isFinite(a[from + k]))) image.data.set([255, 0, 255], to);
      image.data[to + 3] = 255;
    }
    flat.getContext('2d').putImageData(image, 0, 0);
    const pen = canvas.getContext('2d');
    pen.imageSmoothingEnabled = smooth;
    pen.drawImage(flat, 0, 0, cw * zoom, ch * zoom);
    const thin = Math.max(2, cw / 220);
    for (const [mx, my, mw, mh] of marks ?? []) { pen.lineWidth = thin * 2; pen.strokeStyle = '#000'; pen.strokeRect(mx - x0, my - y0, mw, mh); pen.lineWidth = thin; pen.strokeStyle = '#ffe600'; pen.strokeRect(mx - x0, my - y0, mw, mh); }
    return canvas.convertToBlob({ type: 'image/png' }).then(b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); }));
  }

  /** The block of the frame with the highest total of `score`, as [x, y, w, h] from the top left. */
  function busiest(score, w, h, bw, bh) {
    let best = -1, box = [0, 0, bw, bh];
    for (let y = 0; y + bh <= h; y += Math.max(8, bh >> 2)) for (let x = 0; x + bw <= w; x += Math.max(8, bw >> 2)) {
      let s = 0;
      for (let j = y; j < y + bh; j += 2) for (let i = x; i < x + bw; i += 2) s += score[j * w + i];
      if (s > best) { best = s; box = [x, h - y - bh, bw, bh]; }
    }
    return box;
  }
  const edges = (y, w, h) => { const out = new Float32Array(w * h); for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) { const k = j * w + i; out[k] = Math.max(Math.abs(y[k] - y[k + 1]), Math.abs(y[k] - y[k + w])); } return out; };

  function facts(a) {
    let lo = 1, hi = 0, bad = 0, over = 0, under = 0, peak = 0, alphaLo = 1, alphaHi = 0, glare = 0, clear = 0;
    const mean = [0, 0, 0], n = a.length / 4;
    for (let i = 0; i < a.length; i += 4) {
      if (![0, 1, 2, 3].every(k => Number.isFinite(a[i + k]))) { bad++; continue; }
      const y = luma(a, i), m = Math.max(a[i], a[i + 1], a[i + 2]);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
      for (let k = 0; k < 3; k++) mean[k] += clean(a[i + k]) / n;
      if (m > 1.002) { over++; if (m > peak) peak = m; }
      if (Math.min(a[i], a[i + 1], a[i + 2]) < -.02) under++;
      if (a[i + 3] < alphaLo) alphaLo = a[i + 3];
      if (a[i + 3] > alphaHi) alphaHi = a[i + 3];
      if (a[i + 3] < .996) { clear++; if (Math.min(m, 1) > a[i + 3] + .02) glare++; }
    }
    return { lo, hi, mean, bad: bad / n, over: over / n, under: under / n, peak, alphaLo, alphaHi, clear: clear / n, glare: glare / n };
  }

  return window.fl = {
    info: v => { const c = context(v); return { renderer: c.renderer, software: c.software, timer: Boolean(c.timer) }; },
    compile,
    plan(id, uniforms) { programs.get(id).plan = uniforms; },
    drop(id) { const P = programs.get(id); P?.c.gl.deleteProgram(P.p); programs.delete(id); },

    /** Loads images named in the plan, plus a detailed test picture for samplers nobody described. */
    async textures(v, images) {
      const c = context(v), { gl } = c;
      const test = new OffscreenCanvas(512, 512), pen = test.getContext('2d');
      const sky = pen.createLinearGradient(0, 0, 512, 512);
      [[0, '#1d3557'], [.45, '#e76f51'], [.75, '#f4d58d'], [1, '#2a9d8f']].forEach(s => sky.addColorStop(...s));
      pen.fillStyle = sky; pen.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 26; i++) { pen.fillStyle = `hsl(${i * 47} 70% ${30 + i * 2}% / .8)`; pen.beginPath(); pen.arc((i * 197) % 512, (i * 131) % 512, 12 + (i * 29) % 50, 0, 7); pen.fill(); }
      pen.fillStyle = '#fff'; pen.font = '600 72px system-ui'; pen.fillText('Texture', 40, 290);
      const upload = (key, source) => {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const square = Math.log2(source.width) % 1 === 0 && Math.log2(source.height) % 1 === 0;
        for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, square ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        c.textures.set(key, t);
      };
      upload('test', test);
      const cube = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
      for (let i = 0; i < 6; i++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90 + i * 25, 120, 220 - i * 25, 255]));
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      c.textures.set('cube', cube);
      for (const [path, url] of Object.entries(images)) upload(path, await createImageBitmap(await (await fetch(url)).blob()));
    },

    /** Share of the frame a vertex shader covers when drawn with a full-screen quad. */
    covers(id, w, h) { const a = draw(id, { w, h }); let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] === 1) n++; return n / (w * h); },

    /** Draws, keeps the pixels under a name for later calls, and returns the basic facts. */
    shoot(id, view, key, super_ = 0) { const a = super_ ? supersampled(id, view, super_) : draw(id, view); if (key) kept.set(key, { a, w: view.w, h: view.h }); return facts(a); },
    picture: (key, options) => { const k = kept.get(key); return picture(k.a, k.w, k.h, options); },
    gap: (a, b) => gap(kept.get(a).a, kept.get(b).a),
    detail(key, bw, bh) { const { a, w, h } = kept.get(key); return busiest(edges(lumas(a), w, h), w, h, bw, bh); },

    /** Compares one sample per pixel with many. Pixels whose value is a per-pixel hash are left out: grain is meant to differ. */
    aliasing(id, view, key) {
      const { w, h } = view, one = lumas(draw(id, view)), fine = supersampled(id, view), many = lumas(fine), nudge = lumas(draw(id, { ...view, off: [.0017, .0011] }));
      const strong = edges(one, w, h), wrong = new Float32Array(w * h);
      let grain = 0, jagged = 0, edged = 0, worst = 0;
      const wobble = new Float32Array(w * h);
      for (let i = 0; i < one.length; i++) { wobble[i] = Math.abs(one[i] - nudge[i]); if (wobble[i] > .012) grain++; }
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x, noise = Math.max(wobble[i], wobble[i - 1], wobble[i + 1], wobble[i - w], wobble[i + w]);
        const near = Math.max(strong[i], strong[i - 1], strong[i - w]);
        // Where a hard edge crosses the nudge, wobble is large at a few isolated pixels, so cap what grain may excuse.
        const d = Math.abs(one[i] - many[i]) - (grain > w * h * .08 ? 2.5 * noise : 0);
        if (near > .16) edged++;
        if (d > .13) { jagged++; wrong[i] = d; if (d > worst) worst = d; }
      }
      if (key) { kept.set(`${key}1`, { a: draw(id, view), w, h }); kept.set(`${key}N`, { a: fine, w, h }); }
      return { share: jagged / (w * h), ofEdges: edged ? jagged / edged : 0, worst, grain: grain / (w * h), box: busiest(wrong, w, h, Math.min(w, 96), Math.min(h, 60)) };
    },

    /** Finds staircases: runs of one 8-bit value, stepping the same way at both ends by one or two levels. */
    banding(id, view) {
      const { w, h } = view, a = draw(id, { ...view, float: false }), long = Math.max(10, Math.round(Math.min(w, h) / 45));
      const mark = [0, 1, 2].map(() => new Uint8Array(w * h)), widths = [];
      // Dither also leaves long equal runs, but it flickers between them. A band has a clean step to another run on both sides.
      const walk = (k, start, step, n) => {
        const runs = [];
        for (let i = 1, from = 0; i <= n; i++) if (i === n || a[(start + i * step) * 4 + k] !== a[(start + (i - 1) * step) * 4 + k]) { runs.push([from, i - from, a[(start + from * step) * 4 + k]]); from = i; }
        for (let r = 1; r < runs.length - 1; r++) {
          const [from, size, value] = runs[r], down = value - runs[r - 1][2], up = runs[r + 1][2] - value;
          if (size < long || runs[r - 1][1] < long / 3 || runs[r + 1][1] < long / 3 || Math.sign(down) !== Math.sign(up) || Math.abs(down) > 2 || Math.abs(up) > 2) continue;
          widths.push(size);
          for (let j = from; j < from + size; j++) mark[k][start + j * step] = 1;
        }
      };
      for (let k = 0; k < 3; k++) { for (let y = 0; y < h; y += 2) walk(k, y * w, 1, w); for (let x = 0; x < w; x += 2) walk(k, x, w, h); }
      let all = 0, dark = 0, seen = 0;
      const score = new Float32Array(w * h);
      for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
        const i = y * w + x, hit = mark[0][i] + mark[1][i] + mark[2][i];
        seen++;
        if (!hit) continue;
        all++; score[i] = 1;
        // Behind a see-through pixel is the page, so its tone here says nothing.
        if (a[i * 4 + 3] > 127 && Math.max(a[i * 4], a[i * 4 + 1], a[i * 4 + 2]) < 110) dark++;
      }
      widths.sort((p, q) => p - q);
      return { share: all / seen, dark: dark / seen, width: widths[widths.length >> 1] ?? 0, box: busiest(score, w, h, Math.min(w, 160), Math.min(h, 100)) };
    },

    /** Reads back where a guarded shader marked an undefined call: { line, kind, share, box } for each. */
    undefineds(id, view) {
      const { w, h } = view, a = draw(id, view), hits = new Map();
      for (let i = 0; i < a.length; i += 4) if (a[i] > 0) {
        const key = `${a[i]},${a[i + 1]}`, x = (i / 4) % w, y = h - 1 - Math.floor(i / 4 / w), g = hits.get(key) ?? { line: a[i], kind: a[i + 1], n: 0, x, y };
        g.n++; hits.set(key, g);
      }
      return [...hits.values()].map(g => ({ ...g, share: g.n / (w * h) }));
    },
    broken(key) { const { a, w, h } = kept.get(key); for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return { x: (i >> 2) % w, y: h - 1 - Math.floor((i >> 2) / w), nan: Number.isNaN(a[i]) }; },

    /** How the picture and its motion behave around time t: detail, blockiness, and evenness of movement. */
    character(id, view, frames = 7) {
      const { w, h, t } = view, list = Array.from({ length: frames }, (_, i) => draw(id, { ...view, t: t + i / 60 })), a = list[0];
      let detail = 0, same = 0, n = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { const i = (y * w + x) * 4, d = Math.abs(luma(a, i) - luma(a, i + 4)); detail += d; if (a[i] === a[i + 4] && a[i + 1] === a[i + 5] && a[i + 2] === a[i + 6]) same++; n++; }
      const moves = list.slice(1).map((b, i) => gap(b, list[i])), mean = moves.reduce((s, m) => s + m, 0) / moves.length;
      const f = facts(a);
      return { detail: detail / n, same: same / n, move: mean, still: moves.filter(m => m === 0).length / moves.length, rough: mean ? (Math.max(...moves) - Math.min(...moves)) / mean : 0, light: (f.mean[0] + f.mean[1] + f.mean[2]) / 3, lo: f.lo, hi: f.hi, bad: f.bad };
    },

    /** Step and change of step across the seam, against the same two measures elsewhere in the loop. */
    seam(id, view, loop) {
      const dt = 1 / 60, at = t => draw(id, { ...view, t }), size = list => { const [a, b, c] = list; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(clean(a[i]) - 2 * clean(b[i]) + clean(c[i])); return s / a.length; };
      const here = [at(loop - dt), at(0), at(dt)], usual = [.13, .29, .47, .61, .83].map(f => { const t = f * loop, l = [at(t - dt), at(t), at(t + dt)]; return { step: gap(l[0], l[1]), bend: size(l) }; });
      const top = k => Math.max(...usual.map(u => u[k]));
      kept.set('loop0', { a: here[1], w: view.w, h: view.h }); kept.set('loop1', { a: at(loop), w: view.w, h: view.h });
      return { step: gap(here[0], here[1]), usualStep: top('step'), bend: size(here), usualBend: top('bend'), ends: gap(kept.get('loop0').a, kept.get('loop1').a) };
    },

    /** Pixel difference of two kept frames in 8-bit levels, raw and after a small blur that hides grain. */
    differ(keyA, keyB, gain = 8) {
      const A = kept.get(keyA), B = kept.get(keyB), { w, h } = A, n = w * h, hist = new Uint32Array(256), out = new Float32Array(n * 4);
      let sum = 0, max = 0;
      const scale = B.w / w, soft = new Float32Array(n), score = new Float32Array(n);
      const pick = (x, y, k) => {
        if (scale === 1) return clean(B.a[(y * w + x) * 4 + k]);
        const fx = Math.min(B.w - 1.001, Math.max(0, (x + .5) * scale - .5)), fy = Math.min(B.h - 1.001, Math.max(0, (y + .5) * scale - .5)), ix = Math.floor(fx), iy = Math.floor(fy), ux = fx - ix, uy = fy - iy;
        const g = (i, j) => clean(B.a[(j * B.w + i) * 4 + k]);
        return (g(ix, iy) * (1 - ux) + g(ix + 1, iy) * ux) * (1 - uy) + (g(ix, iy + 1) * (1 - ux) + g(ix + 1, iy + 1) * ux) * uy;
      };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let m = 0;
        for (let k = 0; k < 3; k++) { const d = clean(A.a[i * 4 + k]) - pick(x, y, k); out[i * 4 + k] = Math.min(1, Math.abs(d) * gain); soft[i] += d / 3; if (Math.abs(d) > m) m = Math.abs(d); }
        const da = Math.abs(clean(A.a[i * 4 + 3]) - pick(x, y, 3)); if (da > m) m = da;
        out[i * 4 + 3] = 1; score[i] = m; sum += m; if (m > max) max = m; hist[Math.round(m * 255)]++;
      }
      let left = n * .001, p999 = 255;
      while (p999 > 0 && (left -= hist[p999]) > 0) p999--;
      let blurred = 0;
      for (let y = 0; y + 8 <= h; y += 4) for (let x = 0; x + 8 <= w; x += 4) { let s = 0; for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) s += soft[(y + j) * w + x + i]; blurred = Math.max(blurred, Math.abs(s) / 64); }
      kept.set('diff', { a: out, w, h });
      return { max: max * 255, mean: sum / n * 255, p999, blurred: blurred * 255, box: busiest(score, w, h, Math.min(w, 96), Math.min(h, 60)) };
    },

    /**
     * GPU time per frame for each entry, one figure per round; round r samples times[r % times.length].
     * Three things make naive timings wrong, and this avoids each:
     *  - A tile-based GPU skips opaque draws that later ones cover. Blending keeps every draw.
     *  - Separate passes can overlap, so cost per draw depends on how many there are. One pass keeps it linear.
     *  - The clock speeds up under sustained load and slows when idle, so light work looks dear. Short bursts of equal
     *    length with a rest after each keep the clock steady, and taking entries in turn lands any change on all of them.
     */
    async time(entries, { rounds = 15, burst = 4, rest = 5 } = {}) {
      const pause = ms => new Promise(r => setTimeout(r, ms));
      const run = async (e, r = 0) => {
        const P = programs.get(e.id), { gl, timer } = P.c, q = timer?.make(), n = e.n;
        gl.useProgram(P.p);
        const count = feed(P);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target(P.c, e.w, e.h, false).frame);
        gl.viewport(0, 0, e.w, e.h);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        const began = performance.now();
        if (q) timer.begin(q);
        for (let i = 0; i < n; i++) { setAll(P, { ...e, t: e.times[r % e.times.length] + i * .001 }); gl.drawArrays(gl.TRIANGLES, 0, count); }
        if (q) timer.end();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        const wall = performance.now() - began;
        if (gl.isContextLost()) throw new Error('GPU_RESET');
        for (let i = 0; q && !timer.ready(q); i++) { if (i > 2000) return null; await pause(1); }
        const ms = q ? (timer.bad() ? null : timer.read(q) / 1e6 / n) : wall / n;
        await pause(rest);
        return ms;
      };
      const settle = async e => { e.n = 1; for (let k = 0; k < 4; k++) e.n = Math.max(1, Math.min(64, Math.round(burst / Math.max(await run(e, k) ?? burst, .01)))); };
      // A draw longer than the burst would raise the clock, so heavy shaders are timed on a smaller frame.
      entries[0].n = 1;
      await run(entries[0]);
      const one = await run(entries[0]) ?? 1, shrink = one > burst * 1.5 ? Math.sqrt(burst / one) : 1;
      for (const e of entries) { e.w = Math.max(16, Math.round(e.w * shrink)); e.h = Math.max(16, Math.round(e.h * shrink)); e.ms = []; await settle(e); }
      for (let r = 0; r < rounds; r++) for (const e of r % 2 ? [...entries].reverse() : entries) e.ms.push(await run(e, r));
      return { ms: entries.map(e => e.ms), w: entries[0].w, h: entries[0].h };
    },
  }, true;
}
