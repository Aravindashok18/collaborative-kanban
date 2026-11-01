// End-to-end UI test in real Chrome: genuine mouse drags, two isolated browser sessions
// (so cookies and sockets are separate), assertions on what each user sees, and the
// screenshots used in the README.
//
//   Needs: API + frontend running against a FRESHLY SEEDED database (SEED_DEMO=true),
//          and Chrome installed (set CHROME_PATH if it is not in a standard location).
//   Run:   npm install && npm run e2e
//   Env:   APP_URL (default http://localhost:5173), API_URL (default http://localhost:4000)
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../screenshots');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((p) => p && fs.existsSync(p));
if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.');

// A Bangalore board id, fetched as a Bangalore admin, to prove a Hyderabad user cannot open it.
async function foreignBoardId() {
  const post = (url, body, token) =>
    fetch(`${API}/api${url}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const { accessToken } = await post('/auth/login', { email: 'sneha@abc.example', password: 'Demo@1234' });
  const me = await post('/auth/me', null, accessToken);
  const tenant = me.organizations[0].tenants.find((t) => t.name === 'Bangalore');
  return (await post(`/boards?tenantId=${tenant.id}`, null, accessToken)).boards[0].id;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, fn) => async () => {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (e) {
    results.push(['FAIL', name, e.message.replace(/\n/g, ' | ').slice(0, 400)]);
  }
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const newUser = async (email, { width = 1440, height = 900, scheme = 'light', mobile = false } = {}) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.goto(`${APP}/login`);
  await page.waitForSelector('input[type=email]');
  await page.type('input[type=email]', email);
  await page.type('input[type=password]', 'Demo@1234');
  await page.click('button.btn-primary');
  await page.waitForSelector('.topbar');
  return { page, context };
};

const shot = (page, name, opts = {}) => page.screenshot({ path: `${OUT}/${name}.png`, ...opts });
const titles = (page, col) =>
  page.$$eval('.column', (cols, i) => [...cols[i].querySelectorAll('.card-title')].map((e) => e.textContent), col);
const cardHandle = (page, title) =>
  page.evaluateHandle((t) => [...document.querySelectorAll('.card')].find((c) => c.querySelector('.card-title').textContent === t), title);

async function dragCard(page, title, targetTitle, where = 'below') {
  const card = (await cardHandle(page, title)).asElement();
  const target = (await cardHandle(page, targetTitle)).asElement();
  const a = await card.boundingBox();
  const b = await target.boundingBox();
  const ty = where === 'below' ? b.y + b.height * 0.8 : b.y + b.height * 0.2;
  await page.mouse.move(a.x + a.width / 2, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + 32, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, ty, { steps: 30 });
  await sleep(200);
  await page.mouse.up();
  await sleep(700);
}

// ---- anonymous: login page ----------------------------------------------------
{
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 860 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.goto(`${APP}/login`);
  await page.waitForSelector('.demo');
  await shot(page, '01-login');
  await context.close();
}

const priya = await newUser('priya@abc.example');
const arjun = await newUser('arjun@abc.example');
const openBoard = async (page, name) => {
  await page.goto(APP);
  await page.waitForSelector('.board-tile');
  await page.evaluate((n) => [...document.querySelectorAll('.board-tile')].find((t) => t.querySelector('h3').textContent === n).click(), name);
  await page.waitForSelector('.column');
  await sleep(600);
};

await shot(priya.page, '02-dashboard');
await openBoard(priya.page, 'Website Development');
await openBoard(arjun.page, 'Website Development');
await sleep(500);

await check('presence: both users see each other online', async () => {
  const p = await priya.page.$eval('.presence-count', (e) => e.textContent);
  const a = await arjun.page.$eval('.presence-count', (e) => e.textContent);
  assert.equal(p, '2 online');
  assert.equal(a, '2 online');
})();

await shot(priya.page, '03-kanban-board');

// ---- real drags ----------------------------------------------------------------
await check('drag a card to another column (real mouse) and it persists', async () => {
  await dragCard(priya.page, 'Create Login Page', 'Develop Registration API', 'below');
  const prog = await titles(priya.page, 1);
  assert.ok(prog.includes('Create Login Page'), `In Progress = ${prog}`);
  assert.ok(!(await titles(priya.page, 0)).includes('Create Login Page'));
  await sleep(300);
  await priya.page.reload();
  await priya.page.waitForSelector('.column');
  assert.deepEqual((await titles(priya.page, 1)).slice(0, 2), ['Develop Registration API', 'Create Login Page']);
})();

await check('the other user sees the move without reloading', async () => {
  const prog = await titles(arjun.page, 1);
  assert.deepEqual(prog.slice(0, 2), ['Develop Registration API', 'Create Login Page']);
})();

await check('reorder within a column (real mouse)', async () => {
  const before = await titles(priya.page, 0);
  assert.deepEqual(before.slice(0, 2), ['Fix API Validation', 'Design Dashboard Wireframes']);
  await dragCard(priya.page, 'Design Dashboard Wireframes', 'Fix API Validation', 'above');
  assert.deepEqual((await titles(priya.page, 0)).slice(0, 2), ['Design Dashboard Wireframes', 'Fix API Validation']);
  await sleep(300);
  assert.deepEqual((await titles(arjun.page, 0)).slice(0, 2), ['Design Dashboard Wireframes', 'Fix API Validation'], 'other session matches');
})();

await check('undo puts the card back', async () => {
  await priya.page.click('[aria-label=Undo]');
  await sleep(900);
  assert.deepEqual((await titles(priya.page, 0)).slice(0, 2), ['Fix API Validation', 'Design Dashboard Wireframes']);
  assert.deepEqual((await titles(arjun.page, 0)).slice(0, 2), ['Fix API Validation', 'Design Dashboard Wireframes']);
  await priya.page.click('[aria-label=Redo]');
  await sleep(900);
  assert.deepEqual((await titles(priya.page, 0)).slice(0, 2), ['Design Dashboard Wireframes', 'Fix API Validation']);
})();

// ---- composer ------------------------------------------------------------------
await check('add a card from the column composer; it appears for the other user', async () => {
  await priya.page.evaluate(() => document.querySelectorAll('.add-card')[0].click());
  await priya.page.waitForSelector('.composer textarea');
  await priya.page.type('.composer textarea', 'Write the deployment runbook');
  await priya.page.keyboard.press('Enter');
  await sleep(800);
  await priya.page.keyboard.press('Escape');
  assert.ok((await titles(priya.page, 0)).includes('Write the deployment runbook'));
  assert.ok((await titles(arjun.page, 0)).includes('Write the deployment runbook'));
})();

// ---- real-time side by side ------------------------------------------------------
await check('side-by-side screenshot of a live update', async () => {
  await dragCard(arjun.page, 'Set Up CI Pipeline', 'Test Authentication', 'below');
  await sleep(250); // inside the 1.5s highlight window on Priya's screen
  await priya.page.setViewport({ width: 1100, height: 700 });
  await arjun.page.setViewport({ width: 1100, height: 700 });
  await sleep(400);
  const a = await priya.page.screenshot({ encoding: 'base64' });
  const b = await arjun.page.screenshot({ encoding: 'base64' });
  const composite = await browser.newPage();
  await composite.setViewport({ width: 2240, height: 780 });
  await composite.setContent(`<body style="margin:0;background:#e9ecf5;font:600 20px system-ui;color:#171b2d">
    <div style="display:flex;gap:20px;padding:20px">
      <figure style="margin:0"><figcaption style="padding:0 0 10px">Priya (Tenant Admin) · browser A</figcaption><img style="width:1090px;border-radius:10px;box-shadow:0 8px 30px rgb(0 0 0/20%)" src="data:image/png;base64,${a}"></figure>
      <figure style="margin:0"><figcaption style="padding:0 0 10px">Arjun (Member) · browser B &nbsp;— just dragged “Set Up CI Pipeline” to Testing</figcaption><img style="width:1090px;border-radius:10px;box-shadow:0 8px 30px rgb(0 0 0/20%)" src="data:image/png;base64,${b}"></figure>
    </div></body>`);
  await composite.screenshot({ path: `${OUT}/05-realtime-two-users.png`, fullPage: true });
  await composite.close();
  await priya.page.setViewport({ width: 1440, height: 900 });
  await arjun.page.setViewport({ width: 1440, height: 900 });
  assert.ok((await titles(priya.page, 2)).includes('Set Up CI Pipeline'), 'Priya sees the move');
})();

// ---- task panel + conflicts ------------------------------------------------------
await check('task details open; conflicting edits show the merge dialog', async () => {
  const open = (page) => page.evaluate(() => [...document.querySelectorAll('.card')].find((c) => c.querySelector('.card-title').textContent === 'Fix API Validation').click());
  await open(priya.page);
  await priya.page.waitForSelector('.drawer .title-input');
  await open(arjun.page);
  await arjun.page.waitForSelector('.drawer .title-input');
  await sleep(500);
  await shot(priya.page, '04-task-details');

  // Priya starts editing first, so she has unsaved changes based on the old version
  await priya.page.$eval('.drawer .title-input', (el) => { el.focus(); el.select(); });
  await priya.page.type('.drawer .title-input', 'Validate API payloads');
  await priya.page.select('.drawer .field-grid label:nth-child(2) select', 'urgent');

  // Meanwhile Arjun saves a new title and description
  await arjun.page.$eval('.drawer .title-input', (el) => { el.focus(); el.select(); });
  await arjun.page.type('.drawer .title-input', 'Harden API input validation');
  await arjun.page.click('.drawer textarea');
  await arjun.page.keyboard.type(' Also validate enum values.');
  await arjun.page.click('.drawer-foot .btn-primary');
  await sleep(1200);
  assert.ok(await priya.page.$('.notice'), 'warns that someone else updated the card');
  await priya.page.click('.drawer-foot .btn-primary');
  await priya.page.waitForSelector('.modal');
  await sleep(400);
  await shot(priya.page, '06-conflict-dialog');
  const conflictFields = await priya.page.$$eval('.conflict legend', (l) => l.map((e) => e.textContent));
  assert.deepEqual(conflictFields, ['Title'], 'only the overlapping field is a conflict; priority and description merge');
  await priya.page.evaluate(() => [...document.querySelectorAll('.conflict-option')].find((o) => o.textContent.includes('Your version')).click());
  await priya.page.click('.modal-foot .btn-primary');
  await sleep(900);
  const final = await priya.page.evaluate(() => ({
    title: document.querySelector('.title-input').value,
    desc: document.querySelector('.drawer textarea').value,
    prio: document.querySelector('.drawer .field-grid label:nth-child(2) select').value,
  }));
  assert.equal(final.title, 'Validate API payloads');
  assert.match(final.desc, /Also validate enum values/, "Arjun's description survived");
  assert.equal(final.prio, 'urgent');
  await priya.page.keyboard.press('Escape');
})();

// ---- activity ---------------------------------------------------------------------
await check('activity drawer lists the live history', async () => {
  await priya.page.evaluate(() => [...document.querySelectorAll('.board-head button')].find((b) => b.textContent.includes('Activity')).click());
  await priya.page.waitForSelector('.drawer-activity li');
  await sleep(300);
  await shot(priya.page, '07-activity', { clip: { x: 0, y: 0, width: 1440, height: 900 } });
  const lines = await priya.page.$$eval('.drawer-activity li p', (p) => p.map((e) => e.textContent));
  assert.ok(lines.some((l) => /moved .*Create Login Page/.test(l)));
  await priya.page.evaluate(() => [...document.querySelectorAll('.board-head button')].find((b) => b.textContent.includes('Activity')).click());
})();

// ---- roles ------------------------------------------------------------------------
await check('a Member cannot see admin controls; a Tenant Admin can', async () => {
  assert.equal(await arjun.page.$('.board-head .btn:nth-of-type(1)') !== null, true);
  const arjunHas = await arjun.page.evaluate(() => [...document.querySelectorAll('.board-head button')].some((b) => b.textContent.includes('Column')));
  const priyaHas = await priya.page.evaluate(() => [...document.querySelectorAll('.board-head button')].some((b) => b.textContent.includes('Column')));
  assert.equal(arjunHas, false);
  assert.equal(priyaHas, true);
})();

// ---- members + organization pages ---------------------------------------------------
await check('members page', async () => {
  await priya.page.goto(`${APP}/members`);
  await priya.page.waitForSelector('.member-list li');
  await sleep(400);
  await shot(priya.page, '08-members');
  const names = await priya.page.$$eval('.member-list .member-info strong', (e) => e.map((x) => x.textContent));
  assert.ok(names.some((n) => n.startsWith('Rahul')), 'org admin listed via organization');
  assert.ok(names.some((n) => n.startsWith('Arjun')));
  assert.ok(!names.some((n) => n.startsWith('Sneha')), 'Bangalore people never appear in Hyderabad');
})();

const rahul = await newUser('rahul@abc.example');
await check('org admin: organization page, branch switcher', async () => {
  await rahul.page.goto(`${APP}/organization`);
  await rahul.page.waitForSelector('.row-list li');
  await sleep(400);
  await shot(rahul.page, '09-organization');
  const tabs = await rahul.page.$$eval('.tenant-tab', (t) => t.map((e) => e.textContent));
  assert.deepEqual(tabs, ['Bangalore', 'Chennai', 'Hyderabad']);
  assert.equal(await priya.page.$('.subnav a[href="/organization"]'), null, 'Tenant Admin has no Organization page');
})();

// ---- isolation in the UI --------------------------------------------------------------
await check('deep link to another branch\'s board is refused in the UI', async () => {
  const blr = await foreignBoardId();
  await priya.page.goto(`${APP}/boards/${blr}`);
  await priya.page.waitForSelector('.empty-state');
  const text = await priya.page.$eval('.empty-state', (e) => e.textContent);
  assert.match(text, /Board not available/);
})();

// ---- dark + mobile ---------------------------------------------------------------------
{
  const dark = await newUser('priya@abc.example', { scheme: 'dark' });
  await openBoard(dark.page, 'Website Development');
  await sleep(500);
  await shot(dark.page, '03b-kanban-board-dark');
  await dark.context.close();

  const mobile = await newUser('arjun@abc.example', { width: 390, height: 844, mobile: true });
  await openBoard(mobile.page, 'Website Development');
  await sleep(500);
  await shot(mobile.page, '10-mobile-board');
  const overflow = await mobile.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  results.push([overflow ? 'FAIL' : 'PASS', 'mobile: page itself does not scroll horizontally']);
  await mobile.context.close();
}

await browser.close();
for (const r of results) console.log(r.join('  '));
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} UI checks passed`);
process.exit(failed ? 1 : 0);
