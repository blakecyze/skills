// Draws finished frames: background, page, cursor, caption. Runs in its own tab and streams raw pixels to ffmpeg.

import { createServer } from 'node:http';

export async function composer(browser, look, sink) {
  const shots = new Map();
  let nextId = 0, failed = null;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      try { for await (const chunk of req) await sink(chunk); res.end(); } catch (error) { failed = error; res.writeHead(500).end(); }
    } else if (req.url === '/') res.setHeader('content-type', 'text/html').end('<!doctype html><title>compose</title>');
    else { const png = shots.get(req.url.slice(1)); shots.delete(req.url.slice(1)); res.end(png); }
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const page = await browser.page({ width: 400, height: 300 });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { settle: 0 });
  await page.eval(studio, look);

  let chain = Promise.resolve(), waiting = 0;
  const queue = job => {
    waiting++;
    chain = chain.then(job).finally(() => { waiting--; });
    chain.catch(() => {});
    return chain;
  };
  return {
    /** Queues a frame. Resolves early while the queue is short, so capture and drawing overlap. */
    async draw(png, state) {
      const id = String(++nextId);
      shots.set(id, png);
      if (failed) throw failed;
      const done = queue(() => page.eval((i, s) => window.studio.draw(i, s), id, state));
      if (waiting > 3) await done;
    },
    mark: name => queue(() => page.eval(n => window.studio.mark(n), name)),
    diff: (a, b) => queue(() => page.eval((x, y) => window.studio.diff(x, y), a, b)),
    dissolve: name => queue(() => page.eval(n => window.studio.keep(n), name)),
    flush: () => chain,
    close() { server.closeAllConnections(); server.close(); },
  };
}

function studio({ W, H, S, k, dpr, card, background, radius, shadow, ink }) {
  const make = (w, h, read) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d', { willReadFrequently: read, alpha: false }); g.imageSmoothingQuality = 'high'; return g; };
  const g = make(W, H, true);

  const ground = make(W, H, true);
  if (background.length === 1) ground.fillStyle = background[0];
  else { const l = ground.createLinearGradient(0, 0, W, H); background.forEach((c, i) => l.addColorStop(i / (background.length - 1), c)); ground.fillStyle = l; }
  ground.fillRect(0, 0, W, H);
  if (background.length > 1) {
    // One level of noise, so a soft gradient does not band after encoding.
    const d = ground.getImageData(0, 0, W, H);
    for (let i = 0; i < d.data.length; i += 4) { const n = Math.random() * 3 - 1.5; d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n; }
    ground.putImageData(d, 0, 0);
  }
  // The shadow is drawn once and scaled with the camera: it has no detail to lose.
  const spread = 90 * S, shade = new OffscreenCanvas(card.w + spread * 2, card.h + spread * 2), sg = shade.getContext('2d');
  // Only the shadow is wanted, so the shape casting it is drawn off the canvas.
  if (shadow) for (const [blur, y, a] of [[70, 28, 0.28], [14, 4, 0.16]]) {
    sg.shadowColor = `rgba(0,0,0,${a})`; sg.shadowBlur = blur * S; sg.shadowOffsetX = 1e4; sg.shadowOffsetY = y * S;
    sg.beginPath(); sg.roundRect(spread - 1e4, spread, card.w, card.h, radius); sg.fill();
  }

  const ART = {
    arrow: { body: new Path2D('M0 0V17.2L4 13.5L6.7 19.7L9.6 18.5L6.9 12.4H12.5Z'), fill: '#111', line: '#fff', width: 1.5 },
    text: { body: new Path2D('M-3.4 -9Q-0.6 -9 0 -7.6Q0.6 -9 3.4 -9M0 -7.6V7.6M-3.4 9Q-0.6 9 0 7.6Q0.6 9 3.4 9'), stroke: true },
    hand: {
      body: new Path2D('M-1.5 1.6C-1.5 .6 -.8 0 0 0S1.5 .6 1.5 1.6V7.2C1.5 6.4 2.2 5.9 2.9 5.9C3.7 5.9 4.4 6.5 4.4 7.3V8C4.4 7.2 5.1 6.7 5.8 6.7C6.6 6.7 7.3 7.3 7.3 8.1V8.9C7.3 8.1 7.9 7.7 8.5 7.7C9.4 7.7 10 8.3 10 9.2V13.4C10 15.6 8.5 16.6 8.3 18.2V19.5H.5V18.3C.1 16.6 -1.9 15 -3.3 12.7C-4.1 11.4 -5.2 10.3 -5.6 9.7C-6.1 8.9 -5.7 8.1 -5 7.8C-4.2 7.4 -3.2 7.8 -2.5 8.7L-1.5 10Z'),
      fill: '#fff', line: '#111', width: 1.2, detail: new Path2D('M1.5 7.2V11M4.4 8V11M7.3 8.9V11.2'),
    },
  };
  const pointer = ({ x, y, kind, size, press, alpha }) => {
    if (alpha <= 0) return;
    g.save();
    g.globalAlpha = alpha;
    g.translate(x, y);
    if (kind === 'touch') {
      g.scale(size, size); g.beginPath(); g.arc(0, 0, 17 - 3 * press, 0, 7);
      g.fillStyle = 'rgba(90,90,96,.42)'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = 'rgba(255,255,255,.85)'; g.stroke();
      return g.restore();
    }
    const art = ART[kind], k = size * (kind === 'hand' ? 1.12 : 1) * (1 - 0.16 * press);
    g.scale(k, k); g.lineJoin = g.lineCap = 'round';
    // Shadow offsets ignore the transform, so they are given in output pixels.
    g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 3 * k; g.shadowOffsetY = 1.2 * k;
    if (art.stroke) { g.lineWidth = 3.2; g.strokeStyle = '#fff'; g.stroke(art.body); g.shadowColor = 'transparent'; g.lineWidth = 1.4; g.strokeStyle = '#111'; g.stroke(art.body); return g.restore(); }
    g.lineWidth = art.width * 2; g.strokeStyle = art.line; g.stroke(art.body);
    g.shadowColor = 'transparent'; g.fillStyle = art.fill; g.fill(art.body);
    if (art.detail) { g.lineWidth = 1.1; g.stroke(art.detail); }
    g.restore();
  };

  const unit = Math.min(W, H);
  const caption = ({ text, alpha, top }) => {
    const size = Math.round(unit * 0.042);
    g.save();
    g.font = `600 ${size}px ui-sans-serif, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const lines = [''];
    for (const word of text.split(/\s+/)) { const next = `${lines.at(-1)} ${word}`.trim(); if (lines.at(-1) && g.measureText(next).width > W * 0.8) lines.push(word); else lines[lines.length - 1] = next; }
    const w = Math.max(...lines.map(l => g.measureText(l).width)) + size * 1.5, h = lines.length * size * 1.25 + size * 0.8;
    const y = (top ? unit * 0.1 : H - unit * 0.1 - h) + (1 - alpha) * size * 0.35 * (top ? -1 : 1);
    g.globalAlpha = alpha; g.fillStyle = ink[0]; g.beginPath(); g.roundRect((W - w) / 2, y, w, h, size * 0.5); g.fill();
    g.fillStyle = ink[1]; lines.forEach((l, i) => g.fillText(l, W / 2, y + size * 0.4 + size * 1.25 * (i + 0.53)));
    g.restore();
  };

  let last, kept = {};
  const marks = {};
  window.studio = {
    async draw(id, { region, camera: { x, y, z }, cursor, words, fade, open }) {
      const bitmap = await createImageBitmap(await (await fetch(`/${id}`)).blob());
      last?.bitmap.close();
      last = { bitmap, region };
      g.drawImage(ground.canvas, 0, 0);
      const X = v => (v - x) * z, Y = v => (v - y) * z, left = X(card.x), top = Y(card.y), s = k * z / dpr;
      if (shadow) g.drawImage(shade, X(card.x - spread), Y(card.y - spread), shade.width * z, shade.height * z);
      g.save();
      g.beginPath(); g.roundRect(left, top, card.w * z, card.h * z, radius * z); g.clip();
      g.drawImage(bitmap, left + region[0] * k * z, top + region[1] * k * z, bitmap.width * s, bitmap.height * s);
      g.restore();
      if (cursor) pointer(cursor);
      if (words) caption(words);
      if (fade) { g.globalAlpha = fade.alpha; g.drawImage(kept[fade.from], 0, 0); g.globalAlpha = 1; }
      if (open) window.studio.keep('open');
      await fetch('/out', { method: 'POST', body: g.getImageData(0, 0, W, H).data });
    },
    async keep(name) { kept[name] = await createImageBitmap(g.canvas); },
    /** Remembers the page as last drawn, one sample per CSS pixel, without the cursor or camera. */
    mark(name) {
      const { bitmap, region } = last, m = make(region[2], region[3], true);
      m.imageSmoothingEnabled = false;
      m.drawImage(bitmap, 0, 0, region[2], region[3]);
      marks[name] = { region, data: m.getImageData(0, 0, region[2], region[3]).data };
    },
    diff(a, b) {
      const [A, B] = [marks[a], marks[b]];
      const x0 = Math.max(A.region[0], B.region[0]), y0 = Math.max(A.region[1], B.region[1]);
      const x1 = Math.min(A.region[0] + A.region[2], B.region[0] + B.region[2]), y1 = Math.min(A.region[1] + A.region[3], B.region[1] + B.region[3]);
      let count = 0, box = [1e9, 1e9, 0, 0];
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = ((y - A.region[1]) * A.region[2] + x - A.region[0]) * 4, j = ((y - B.region[1]) * B.region[2] + x - B.region[0]) * 4;
        if (Math.max(Math.abs(A.data[i] - B.data[j]), Math.abs(A.data[i + 1] - B.data[j + 1]), Math.abs(A.data[i + 2] - B.data[j + 2])) < 3) continue;
        count++; box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
      }
      return { count, box: count ? [box[0], box[1], box[2] - box[0] + 1, box[3] - box[1] + 1] : null };
    },
  };
}
