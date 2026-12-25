export const input = Array.from({ length: 3000 }, (_, i) => ({ id: i, team: `t${i % 40}`, score: (i * 31) % 97 }));
export const oldVersion = rows => rows.reduce((acc, r) => ({ ...acc, [r.team]: [...(acc[r.team] ?? []), r] }), {});
export const newVersion = rows => { const acc = {}; for (const r of rows) (acc[r.team] ??= []).push(r); return acc; };
