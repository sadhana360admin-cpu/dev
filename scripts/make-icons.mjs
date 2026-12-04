// Renders public/icon.svg into the PNG app icons the PWA manifest needs.
// Run with `npm run icons` after changing the SVG (needs Playwright's Chromium).
import { createRequire } from 'node:module';
// Uses the project's Playwright if installed, otherwise a global one (NODE_PATH).
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';

const svg = fs.readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8');
const sizes = [
  ['pwa-192.png', 192, 1],
  ['pwa-512.png', 512, 1],
  ['maskable-512.png', 512, 0.8], // logo inset so Android's mask doesn't clip it
  ['apple-touch-icon.png', 180, 1],
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, scale] of sizes) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * scale);
  await page.setContent(`<body style="margin:0;background:#fbf7f0;display:grid;place-items:center;width:${size}px;height:${size}px">
    <div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body>`);
  await page.screenshot({ path: new URL(`../public/${name}`, import.meta.url).pathname, omitBackground: false });
  console.log('wrote', name);
}
await browser.close();
