export const input = { rows: Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, name: `User ${i}` })), wanted: ['u3', 'u11'] };
export const oldVersion = ({ rows, wanted }) => wanted.map(id => rows.find(r => r.id === id));
export const newVersion = ({ rows, wanted }) => { const byId = new Map(rows.map(r => [r.id, r])); return wanted.map(id => byId.get(id)); };
