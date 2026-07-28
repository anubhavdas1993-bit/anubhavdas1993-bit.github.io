// Renders the 1200x630 social share card to public/og-image.jpg.
// Run:  node scripts/make-og.mjs
//
// The card is a real page (scripts/og-card.html) in the C2 design tokens, shot
// headless. Keeping it as markup rather than a binary means the wording, the
// URL and the orb frame stay editable, and the card can never drift from the
// site's type and colour by accident.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const card = fileURLToPath(new URL('./og-card.html', import.meta.url));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.goto(`file://${card}`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(1200); // let the webfonts paint before the shot
await page.screenshot({ path: 'public/og-image.jpg', type: 'jpeg', quality: 92 });
console.log('og-image.jpg written');
await browser.close();
