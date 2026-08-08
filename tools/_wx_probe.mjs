/** TEMPORARY: boot probe against an already-running dev server. */
import { chromium } from 'playwright';
import process from 'node:process';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('port', 5214));
const STUBS = arg('stub', '').split(',').filter(Boolean);

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(180000);
// Other agents are saving files constantly; HMR would reload the page mid-boot.
await page.route('**/@vite/client', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: 'export {}' }));
for (const name of STUBS) {
  await page.route(`**/src/**/${name}.js*`, (r) => r.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: `export class ${name} { static id = '${name.toLowerCase()}'; order = 46; async init() {} }`,
  }));
}
page.on('console', (m) => console.log(`[${m.type()}] ${m.text().slice(0, 400)}`));
page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
  window.__T__ = [];
  const w = setInterval(() => {
    if (window.__GAME__) {
      clearInterval(w);
      window.__GAME__.events.on('boot:progress', (p) => {
        window.__T__.push(p);
        console.log(`boot ${p.label} ${Math.round(p.ms)}ms`);
      });
    }
  }, 5);
});

const t0 = Date.now();
try {
  await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: Number(arg('timeout', 240000)) });
  console.log(`\nboot: ${Date.now() - t0}ms`);
  console.log(await page.evaluate(() => window.__BOOT_ERROR__ ?? 'ok'));
} catch (e) {
  console.log(`\nTIMEOUT after ${Date.now() - t0}ms`);
  console.log(JSON.stringify(await page.evaluate(() => window.__T__ ?? []), null, 1));
}
await browser.close();
process.exit(0);
