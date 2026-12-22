import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { apiJSON, demoPhotos, openRoute, setTheme, test } from './fixtures.js';

const batchPhoto = fileURLToPath(new URL('./assets/auto-grid-2-fish.jpg', import.meta.url));

test.use({ viewport: { width: 390, height: 844 } });

/** Every console problem of the page. Read it at the end of a test. */
function watchConsole(page) {
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  return problems;
}

/** Counts the audio contexts made and the sounds started, using the browser's own Web Audio. */
async function countSounds(page) {
  await page.addInitScript(() => {
    window.sounds = { contexts: 0, started: 0 };
    const Real = window.AudioContext;
    window.AudioContext = class extends Real { constructor(...args) { super(...args); window.sounds.contexts += 1; } };
    const start = AudioScheduledSourceNode.prototype.start;
    AudioScheduledSourceNode.prototype.start = function count(...args) { window.sounds.started += 1; return start.apply(this, args); };
  });
  return () => page.evaluate(() => window.sounds);
}

// During a hand-over the old capsule is still leaving, so read the newest one.
const toastOf = (app) => app.locator('.toast-host .toast').last();

async function openScan(app) {
  const round = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: 1 } });
  await openRoute(app, `/rounds/${round.id}`, app.getByRole('region', { name: 'Take or choose photo' }));
  return round;
}

async function expectAxeClean(app, name) {
  const { violations } = await new AxeBuilder({ page: app }).analyze();
  expect.soft(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) })), name).toEqual([]);
}

test('sound effects can be switched off in Settings, and the choice survives a reload', async ({ app }) => {
  const problems = watchConsole(app);
  const sounds = await countSounds(app);
  await openRoute(app, '/settings', app.getByRole('heading', { name: 'Settings', exact: true }));
  const toggle = app.getByRole('checkbox', { name: /^Sound effects/ });
  await expect(toggle).toBeChecked();
  const box = await toggle.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect((await sounds()).contexts, 'nothing before the first tap').toBe(0);

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(app.getByRole('status').filter({ hasText: 'Sound effects off' })).toBeVisible();
  await app.locator('.bottomnav').getByRole('link', { name: 'Ponds' }).click();
  await app.locator('.bottomnav').getByRole('link', { name: 'Settings' }).click();
  expect((await sounds()).started, 'switched off means silent').toBe(0);

  await app.reload();
  await expect(toggle).not.toBeChecked();
  expect(await app.evaluate(() => localStorage.getItem('aquascan_sound_fx'))).toBe('off');

  await toggle.focus();
  await app.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  await expect(app.getByRole('status').filter({ hasText: 'Sound effects on' })).toBeVisible();
  const preview = await sounds();
  expect(preview.contexts).toBe(1);
  expect(preview.started, 'switching on plays a short preview').toBeGreaterThan(0);
  await app.locator('.bottomnav').getByRole('link', { name: 'Ponds' }).click();
  await expect.poll(async () => (await sounds()).started).toBeGreaterThan(preview.started);
  await app.locator('.bottomnav').getByRole('link', { name: 'Settings' }).click();
  await expectAxeClean(app, 'settings');
  expect(problems).toEqual([]);
});

for (const theme of ['light', 'dark']) {
  test(`a scan tells its story in capsules, sound and colour (${theme})`, async ({ app, context }) => {
    test.setTimeout(150_000);
    await setTheme(context, theme);
    const problems = watchConsole(app);
    const sounds = await countSounds(app);
    const toast = toastOf(app);
    await openScan(app);
    await expect(app.locator('.ambient-wash')).toHaveCount(0); // nothing is known yet
    await app.getByRole('heading', { name: 'New scan' }).click(); // a real tap, as sound needs

    await app.locator('#auto-photo-input').setInputFiles(batchPhoto);
    await expect(toast).toHaveText('2 tilapia counted', { timeout: 60_000 });
    await expect(app.locator('.ambient-wash')).toHaveAttribute('data-mood', 'good');
    await expectAxeClean(app, 'capsule');
    const capsule = await toast.boundingBox();
    expect(capsule.y).toBeLessThan(60);
    expect(capsule.height).toBeGreaterThanOrEqual(44);
    expect(capsule.x).toBeGreaterThanOrEqual(16);
    expect(capsule.x + capsule.width).toBeLessThanOrEqual(374);
    expect((await sounds()).started).toBeGreaterThan(0);

    const more = app.getByRole('button', { name: 'One fish more' });
    for (let i = 0; i < 3; i += 1) await more.click();
    await expect(toast).toHaveText('Count updated to 5');
    await expect(app.locator('.toast-host .toast')).toHaveCount(1);
    await toast.click(); // a tap puts it away
    await expect(toast).toHaveCount(0);
    await app.getByRole('button', { name: 'Reset to the AI count, 2' }).click();
    await expect(toast).toHaveText('Reset to AI count');
    await expect(toast).toHaveCount(0, { timeout: 6000 }); // and it leaves by itself

    await app.locator('#auto-photo-input').setInputFiles(demoPhotos.A);
    await expect(toast).toHaveText('Skin erosion found', { timeout: 60_000 });
    await expect(app.locator('.ambient-wash')).toHaveAttribute('data-mood', /critical|moderate/);

    await app.getByRole('button', { name: /^Save & finish/ }).click();
    await app.getByRole('dialog').getByRole('button', { name: 'Save & finish' }).click();
    await expect(app.getByRole('status').filter({ hasText: 'Scan saved' })).toBeVisible();
    await expect(app.getByRole('heading', { name: 'Scan result' }).locator('.head-check')).toBeVisible();
    await app.reload();
    await expect(app.getByRole('heading', { name: 'Scan result' }).locator('.head-check')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test(`text on the ambient wash keeps AA contrast (${theme})`, async ({ app, context }) => {
    await setTheme(context, theme);
    // axe cannot measure text over gradients, so take the worst case: every glow at full strength behind every piece of text.
    const tooLow = () => app.evaluate(() => {
      const style = getComputedStyle(document.body);
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.setProperty('transition', 'none', 'important');
      const parse = (color) => {
        probe.style.color = color;
        const [r, g, b, a = 1] = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
        return { c: [r, g, b], a };
      };
      const token = (name) => parse(style.getPropertyValue(name));
      const over = (top, base) => base.map((v, i) => v * (1 - top.a) + top.c[i] * top.a);
      const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (one, two) => {
        const [a, b] = [light(one), light(two)].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      };
      const wash = document.querySelector('.ambient-wash');
      const glow = token(`--mood-${wash.dataset.mood}`);
      const page = over(glow, over(glow, token('--bg').c));
      const bar = over({ c: token('--bg').c, a: 0.84 }, page);
      const bottom = wash.getBoundingClientRect().bottom;
      const found = [];
      let seen = 0;
      const walker = document.createTreeWalker(document.querySelector('.main'), NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const el = walker.currentNode.parentElement;
        const box = el.getBoundingClientRect();
        if (!walker.currentNode.textContent.trim() || box.width < 2 || box.top > bottom || el.closest('.btn:not(.ghost), .sr-only, .demo-badge, .photo-slot, .batch-photo-btn')) continue;
        const card = el.closest('.card, .group');
        const back = card ? (card.dataset.mood ? over(token(`--mood-${card.dataset.mood}`), token('--surface').c) : token('--surface').c)
          : el.closest('.topbar') ? bar : page;
        seen += 1;
        const value = ratio(parse(getComputedStyle(el).color).c, back);
        if (value < 4.5) found.push(`${walker.currentNode.textContent.trim()}: ${value.toFixed(2)}`);
      }
      // Any status word may meet any mood on a tinted card.
      for (const mood of ['good', 'moderate', 'critical']) {
        const card = over(token(`--mood-${mood}`), token('--surface').c);
        for (const text of ['--text', '--text-muted', '--primary', '--good', '--moderate', '--critical']) {
          if (ratio(token(text).c, card) < 4.5) found.push(`${text} on a ${mood} card`);
        }
      }
      probe.remove();
      return { found, seen };
    });
    const pond = await apiJSON(app.request, 'get', '/ponds/1');
    const scan = pond.rounds.find((r) => r.status === 'completed' && r.health !== 'Insufficient data');
    for (const path of ['/ponds/1', '/ponds/2', `/rounds/${scan.id}`]) {
      await openRoute(app, path, app.locator('.ambient-wash'));
      const { found, seen } = await tooLow();
      expect(seen).toBeGreaterThan(5);
      expect.soft(found, path).toEqual([]);
    }
  });
}

test('glass falls back to solid surfaces, and texture and sound need no network', async ({ app }) => {
  const outside = [];
  app.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1') && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
  await openRoute(app, '/ponds/1', app.getByRole('heading', { name: 'Past checks' }));
  const glass = (selector) => app.locator(selector).evaluate((el) => getComputedStyle(el).backdropFilter);
  expect(await glass('.topbar')).toContain('blur(24px)');
  expect(await glass('.bottomnav')).toContain('blur(24px)');
  const wash = app.locator('.ambient-wash');
  await expect(wash).toHaveCSS('pointer-events', 'none');
  const cdp = await app.context().newCDPSession(app);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  expect(await app.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);
  await expect.poll(() => glass('.topbar')).toBe('none');
  expect(await glass('.bottomnav')).toBe('none');
  expect(outside).toEqual([]);
});

test('Landing and Login keep no trace of the signed-in look', async ({ page }) => {
  for (const path of ['/welcome', '/login']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.locator('body')).not.toHaveClass(/app-ios/);
    await page.getByRole('button', { name: /Switch to dark theme/ }).first().click();
    await expect(page.locator('.toast')).toHaveCount(0);
    await page.getByRole('button', { name: /Switch to light theme/ }).first().click();
  }
});

test.describe('with motion on', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' }, reducedMotion: 'no-preference' });

  test('hover, capsules and the camera frame move once, with transform and opacity only', async ({ app }) => {
    await app.addInitScript(() => {
      window.moved = new Set();
      window.endless = new Set();
      const look = () => {
        for (const a of document.getAnimations()) {
          if (a.effect?.getTiming?.().iterations === Infinity) window.endless.add(a.animationName || 'script');
          for (const frame of a.effect?.getKeyframes?.() ?? []) {
            for (const [key, value] of Object.entries(frame)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key) && value !== undefined) window.moved.add(key);
          }
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const pulses = () => app.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'finder-pulse').length);
    const check = async (where) => {
      const { moved, endless } = await app.evaluate(() => ({ moved: [...window.moved], endless: [...window.endless] }));
      expect.soft(moved.filter((key) => !['transform', 'opacity', 'translate', 'scale', 'rotate'].includes(key) && !/color$/i.test(key)), where).toEqual([]);
      expect.soft(endless, `${where}: nothing loops`).toEqual([]);
    };

    await openRoute(app, '/settings', app.getByRole('heading', { name: 'Settings', exact: true }));
    const row = app.getByRole('link', { name: /^App updates/ });
    await row.hover();
    await expect(row.locator('.row-chev')).toHaveCSS('translate', '2px');
    await app.getByRole('checkbox', { name: /^Sound effects/ }).click();
    await expect(toastOf(app)).toHaveText('Sound effects off');
    await expect(toastOf(app)).toHaveCount(0, { timeout: 6000 });
    await check('settings');

    await openScan(app);
    await expect(app.locator('.finder-corners')).toBeVisible();
    await app.mouse.move(5, 300);
    expect(await pulses(), 'still while idle').toBe(0);
    await app.locator('.batch-take').hover();
    await expect.poll(pulses).toBe(1);
    await expect.poll(pulses).toBe(0);
    await expect(app.locator('.batch-take')).toHaveCSS('translate', '0px -1px');
    await check('new scan');
  });
});
