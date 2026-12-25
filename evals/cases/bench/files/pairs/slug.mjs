export const input = Array.from({ length: 300 }, (_, i) => `Crème Brûlée & Friends, Part ${i}: "The Return"`);
export const oldVersion = list => list.map(s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
export const newVersion = list => list.map(s => { let t = ''; for (const c of s.normalize('NFD').toLowerCase()) t += /[a-z0-9]/.test(c) ? c : /[\u0300-\u036f]/.test(c) ? '' : '-'; return t.replace(/-+/g, '-').replace(/^-|-$/g, ''); });
