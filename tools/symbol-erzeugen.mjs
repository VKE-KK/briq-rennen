// Briq-Rennen-Symbol im Stil des VKE-Datenlogger-Symbols: weißes Quadrat, "E"-Balken aus dem VKE-Logo, Zusatz "RACE"
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url); // Playwright muss installiert sein
const { chromium } = require('playwright');
// Aufruf: node tools/symbol-erzeugen.mjs web   (schreibt die Symbole und vorschau.png in den Ordner)
const OUT = process.argv[2] ?? 'web';
function svg({ voll = false, flagge = true, linien = true } = {}) {
  const s = 256, x = 0.20 * s, h = 0.095 * s, luecke = (0.36 * s - 3 * h) / 2, y0 = 0.13 * s;
  // voll = randlos (maskable): Inhalt in die sichere Mitte verkleinern
  const balken = [['#111', 0.58], ['#d72c29', 0.46], ['#111', 0.58]].map(([f, b], i) => {
    const y = y0 + i * (h + luecke), w = s * b;
    return `<path d="M${x} ${y}H${x + w - h / 2}A${h / 2} ${h / 2} 0 0 1 ${x + w - h / 2} ${y + h}H${x}Z" fill="${f}"/>`;
  }).join('');
  const speed = linien ? [0, 1, 2].map((i) => {
    const y = y0 + i * (h + luecke) + h / 2, l = [20, 27, 20][i];
    return `<line x1="${x - 10 - l}" y1="${y}" x2="${x - 10}" y2="${y}" stroke="${i === 1 ? '#d72c29' : '#111'}" stroke-width="${h * 0.32}" stroke-linecap="round" opacity="${i === 1 ? 0.9 : 0.55}"/>`;
  }).join('') : '';
  // kleine Zielflagge rechts neben dem roten Balken
  const fx = x + s * 0.46 + 8, fy = y0 + h + luecke, q = h / 2;
  const flag = flagge ? [0, 1].flatMap((r) => [0, 1, 2].map((c) => `<rect x="${fx + c * q}" y="${fy + r * q}" width="${q}" height="${q}" fill="${(r + c) % 2 ? '#fff' : '#111'}"/>`)).join('')
    + `<rect x="${fx}" y="${fy}" width="${3 * q}" height="${h}" fill="none" stroke="#111" stroke-width="1.5"/>` : '';
  const text = `<text x="${x - 3}" y="${0.86 * s}" font-family="Inter, Arial, sans-serif" font-weight="800" font-style="italic" font-size="${0.30 * s}" fill="#111" textLength="${0.62 * s}" lengthAdjust="spacingAndGlyphs">RACE</text>`;
  const inhalt = balken + speed + flag + text;
  const bg = voll ? `<rect width="${s}" height="${s}" fill="#fff"/>` : `<rect x="4" y="4" width="${s - 8}" height="${s - 8}" rx="${0.2 * s}" fill="#fff" stroke="#c8c8c8" stroke-width="8"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}">${bg}${voll ? `<g transform="translate(${s * 0.12} ${s * 0.12}) scale(0.76)">${inhalt}</g>` : inhalt}</svg>`;
}
const b = await chromium.launch(); const p = await b.newPage();
const bild = async (datei, groesse, opt) => {
  await p.setViewportSize({ width: groesse, height: groesse });
  await p.setContent(`<html><body style="margin:0;background:transparent">${svg(opt).replace('width="256" height="256"', `width="${groesse}" height="${groesse}"`)}</body></html>`);
  await p.waitForTimeout(100);
  await p.screenshot({ path: OUT + '/' + datei, omitBackground: true });
};
await bild('icon-512.png', 512, {});
await bild('icon-192.png', 192, {});
await bild('icon-maskable-512.png', 512, { voll: true });
await bild('apple-touch-icon.png', 180, { voll: true });
await bild('favicon-64.png', 64, {});
await bild('favicon-32.png', 32, { linien: false });
// Vorschau: groß, klein auf hell und dunkel, iOS-Rundung
await p.setViewportSize({ width: 720, height: 300 });
await p.setContent(`<html><body style="margin:0;display:flex;gap:20px;align-items:center;padding:20px;background:#eee;font:14px Inter">
<img src="data:image/svg+xml;base64,${Buffer.from(svg()).toString('base64')}" width="256">
<div style="background:#1b1b1f;padding:20px;border-radius:12px;display:flex;gap:16px;align-items:center">
<img src="data:image/svg+xml;base64,${Buffer.from(svg()).toString('base64')}" width="64">
<img src="data:image/svg+xml;base64,${Buffer.from(svg()).toString('base64')}" width="40">
<div style="width:120px;height:120px;border-radius:27px;overflow:hidden"><img src="data:image/svg+xml;base64,${Buffer.from(svg({ voll: true })).toString('base64')}" width="120"></div></div>
<img src="data:image/svg+xml;base64,${Buffer.from(svg({ linien: false })).toString('base64')}" width="32"></body></html>`);
await p.waitForTimeout(200); if (process.argv[3] === '--vorschau') await p.screenshot({ path: OUT + '/vorschau.png' });
writeFileSync(OUT + '/icon.svg', svg());
await b.close();
