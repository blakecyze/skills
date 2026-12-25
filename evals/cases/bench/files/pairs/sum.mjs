export const input = Float64Array.from({ length: 20000 }, (_, i) => Math.sin(i));
export const oldVersion = v => { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s); };
export const newVersion = v => { let total = 0; const n = v.length; for (let i = 0; i < n; i++) { const x = v[i]; total += x * x; } return Math.sqrt(total); };
