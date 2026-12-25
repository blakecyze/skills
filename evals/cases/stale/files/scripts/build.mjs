import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const read = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('../dist/index.html', import.meta.url), read('index.html'));
const css = ['tokens.css', 'button.css', 'cart.css', 'seasonal.css'].map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
writeFileSync(new URL('../dist/app.css', import.meta.url), css);
