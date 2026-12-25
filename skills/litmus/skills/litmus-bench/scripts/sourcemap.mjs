// Reads a source map just far enough to say which package each byte came from, and where a minified function was written.

const DIGIT = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));

/** Finds and parses the map a script points to. Returns null when there is none, which is normal. */
export async function loadMap(code, url) {
  const ref = code.slice(-4000).match(/\/\/[#@] sourceMappingURL=(\S+)\s*$/)?.[1];
  if (!ref) return null;
  try {
    const response = await fetch(new URL(ref, url), { signal: AbortSignal.timeout(5000) });
    const map = response.ok ? JSON.parse((await response.text()).replace(/^\)\]\}'[^\n]*\n/, '')) : null;
    return typeof map?.mappings === 'string' ? { sources: map.sources, names: map.names ?? [], lines: decode(map.mappings) } : null;
  } catch { return null; }
}

/** One array per generated line, each holding [column, source index, original line, name index]. */
function decode(mappings) {
  let source = 0, line = 0, name = 0;
  return mappings.split(';').map(row => {
    let column = 0;
    const out = [];
    for (const segment of row ? row.split(',') : []) {
      const fields = [];
      let value = 0, shift = 0;
      for (const c of segment) {
        const d = DIGIT[c];
        value += (d & 31) << shift;
        if (d & 32) shift += 5; else { fields.push(value & 1 ? -(value >> 1) : value >> 1); value = shift = 0; }
      }
      column += fields[0];
      if (fields.length < 4) { out.push([column, -1, 0]); continue; }
      source += fields[1];
      line += fields[2];
      if (fields.length > 4) name += fields[4];
      out.push([column, source, line, fields.length > 4 ? name : -1]);
    }
    return out;
  });
}

const tidy = path => path.replace(/^webpack:\/\/[^/]*\/|^(\.\.?\/)+/g, '').replace(/\?.*$/, '');

/** Where a function was written, its original name if the map kept it, and whether it belongs to a dependency. */
export function origin(map, line, column) {
  let hit;
  for (const segment of map.lines[line] ?? []) { if (segment[0] > column) break; hit = segment; }
  if (!hit || hit[1] < 0) return null;
  const path = map.sources[hit[1]] ?? '?';
  return { at: `${tidy(path).replace(/^.*node_modules\//, '')}:${hit[2] + 1}`, name: map.names[hit[3]], library: path.includes('node_modules/') };
}

/** Characters of generated code per package, largest first. Everything outside node_modules is "own code". */
export function packages(map, code) {
  const sizes = {}, names = map.sources.map(s => s?.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1] ?? 'own code');
  code.split('\n').forEach((text, i) => {
    const row = map.lines[i] ?? [];
    row.forEach(([column, source], k) => {
      if (source < 0) return;
      const name = names[source] ?? 'own code';
      sizes[name] = (sizes[name] ?? 0) + (row[k + 1]?.[0] ?? text.length) - column;
    });
  });
  return Object.entries(sizes).sort((a, b) => b[1] - a[1]);
}
