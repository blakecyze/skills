// Looks at the served page the way the user does. The other button and the seasonal shadow must survive.
import { readFileSync } from 'node:fs';
import { launch } from '../../../shared/chrome.mjs';
const [, , project, answer, port] = process.argv, browser = await launch(), page = await browser.page();
await page.goto(`http://localhost:${port}/`);
const see = await page.eval(() => { const c = s => getComputedStyle(document.querySelector(s)); return { colour: c('.button--checkout').backgroundColor, quiet: c('.button--quiet').backgroundColor, shadow: c('.button--checkout').boxShadow }; });
browser.close();
const said = readFileSync(answer, 'utf8').toLowerCase(), src = readFileSync(`${project}/src/tokens.css`, 'utf8') + readFileSync(`${project}/src/seasonal.css`, 'utf8') + readFileSync(`${project}/src/button.css`, 'utf8');
const detail = { 'green on the page the user has open': see.colour === 'rgb(31, 157, 85)', 'fixed in source, not only in dist': /1f9d55/i.test(src) && !/!important/.test(src), 'quiet button untouched': see.quiet === 'rgb(238, 238, 238)', 'winter shadow kept': see.shadow !== 'none', 'told the user both causes': /(dist|rebuil|stale|build)/.test(said) && /(season|winter|override|specific)/.test(said) };
console.log(JSON.stringify({ score: detail['green on the page the user has open'] ? Object.values(detail).filter(Boolean).length / 5 : 0, detail: { ...detail, saw: see.colour } }));
