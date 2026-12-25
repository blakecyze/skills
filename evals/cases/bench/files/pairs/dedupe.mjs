export const input = Array.from({ length: 4000 }, (_, i) => `sku-${(i * 7919) % 2600}`);
export const oldVersion = list => { const seen = new Set(), out = []; for (const s of list) if (!seen.has(s)) { seen.add(s); out.push(s); } return out; };
export const newVersion = list => { const seen = new Set(), out = []; for (let i = 0; i < list.length; i++) { const s = list[i]; if (!seen.has(s)) { seen.add(s); out.push(s); } } return out; };
