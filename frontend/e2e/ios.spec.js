import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { apiJSON, openRoute, setTheme, test } from './fixtures.js';

const batchPhoto = fileURLToPath(new URL('./assets/auto-grid-2-fish.jpg', import.meta.url));

test.use({ viewport: { width: 390, height: 844 } });

// Reuse the seeded demo pond: extra ponds change what other tests see on Home and Scan.
async function batchRound(app) {
  const round = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: 1 } });
  const input = app.locator('#auto-photo-input');
  await openRoute(app, `/rounds/${round.id}`, app.getByRole('region', { name: 'Take or choose photo' }));
  await input.setInputFiles(batchPhoto);
  await expect(app.locator('.batch-answer.lg')).toHaveText('2 tilapia counted', { timeout: 60_000 });
  return {
    id: round.id,
    stored: () => apiJSON(app.request, 'get', `/rounds/${round.id}`),
    answer: app.locator('.batch-answer.lg'),
    sub: app.locator('.batch-result .batch-sub'),
    stepper: app.getByRole('group', { name: 'Correct the count of batch 1' }),
    more: app.getByRole('button', { name: 'One fish more' }),
    less: app.getByRole('button', { name: 'One fish less' }),
    finish: app.getByRole('button', { name: /^Save & finish/ }),
    patches: `**/api/rounds/${round.id}/batches/*`,
  };
}

async function tap(button, times) {
  for (let i = 0; i < times; i += 1) await button.click();
}

async function expectAxeClean(app, name) {
  const { violations } = await new AxeBuilder({ page: app }).analyze();
  expect.soft(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) })), name).toEqual([]);
}

async function expectSize(target, width, height) {
  const box = await target.boundingBox();
  expect.soft(box.width).toBeGreaterThanOrEqual(width);
  expect.soft(box.height).toBeGreaterThanOrEqual(height);
}

for (const theme of ['light', 'dark']) {
  test(`the batch count can be corrected, reset and saved (${theme})`, async ({ app, context }) => {
    test.setTimeout(120_000);
    await setTheme(context, theme);
    const batch = await batchRound(app);
    await expect(batch.sub).toHaveText('Some fish hidden? Correct the count below.');
    await expectSize(batch.more, 44, 44);
    await expectSize(batch.less, 44, 44);
    const before = await batch.stepper.boundingBox();

    await tap(batch.more, 4);
    await expect(batch.answer).toHaveText('6 tilapia');
    await expect(batch.sub).toHaveText('AI counted 2 · Adjusted +4');
    await expect(batch.finish).toContainText('6');
    expect(await batch.stepper.boundingBox(), 'the buttons stay under the thumb').toEqual(before);
    const reset = app.getByRole('button', { name: 'Reset to the AI count, 2' });
    await expectSize(reset, 44, 44);
    await expectAxeClean(app, 'adjusted count');

    await reset.click();
    await expect(batch.answer).toHaveText('2 tilapia counted');
    await expect.poll(async () => (await batch.stored()).batches[0].adjusted_count).toBeNull();

    await tap(batch.more, 4);
    await expect.poll(async () => (await batch.stored()).batches[0].adjusted_count).toBe(6);
    await app.reload();
    await expect(batch.answer).toHaveText('6 tilapia');

    await batch.finish.click();
    const sheet = app.getByRole('dialog');
    await expect(sheet).toContainText('6 tilapia counted');
    await expectAxeClean(app, 'confirm sheet');
    await sheet.getByRole('button', { name: 'Save & finish' }).click();
    await expect(app.getByRole('heading', { name: 'Scan result' })).toBeVisible();
    await expect(batch.answer.first()).toHaveText('6 tilapia');
    await expect(batch.sub.first()).toHaveText('AI counted 2 · Adjusted +4');
    await expect(batch.stepper).toHaveCount(0);

    const saved = (await batch.stored()).batches[0];
    expect(saved).toMatchObject({ fish_count: 2, adjusted_count: 6, effective_count: 6 });
    await openRoute(app, '/ponds/1', app.getByRole('heading', { name: 'Past checks' }));
    await expect(app.getByRole('main')).toContainText('6 tilapia');
  });
}

test('quick taps save one at a time and finishing waits for the last one', async ({ app }) => {
  test.setTimeout(90_000);
  const batch = await batchRound(app);
  let open = 0;
  let mostOpen = 0;
  const sent = [];
  await app.route(batch.patches, async (route) => {
    if (route.request().method() !== 'PATCH') { await route.continue(); return; }
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    sent.push(route.request().postDataJSON().adjusted_count);
    await new Promise((resolve) => { setTimeout(resolve, sent.length === 1 ? 800 : 200); });
    const response = await route.fetch();
    open -= 1;
    await route.fulfill({ response });
  });
  await tap(batch.more, 5);
  await batch.finish.click();
  await expect(app.getByRole('dialog')).toContainText('7 tilapia counted');
  expect(mostOpen).toBe(1);
  expect(sent.at(-1)).toBe(7);
  await app.getByRole('dialog').getByRole('button', { name: 'Save & finish' }).click();
  await expect(app.getByRole('heading', { name: 'Scan result' })).toBeVisible();
  expect((await batch.stored()).summary?.tilapia_count ?? (await batch.stored()).batches[0].effective_count).toBe(7);
});

test('a count that cannot be saved says so and goes back', async ({ app }) => {
  test.setTimeout(90_000);
  const batch = await batchRound(app);
  await app.route(batch.patches, (route) => (route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, json: { detail: 'Simulated failure.' } }) : route.continue()));
  await batch.more.click();
  await expect(app.locator('.batch-result').getByText('The count was not saved.', { exact: false })).toBeVisible();
  await expect(batch.answer).toHaveText('2 tilapia counted');
  expect((await batch.stored()).batches[0].adjusted_count).toBeNull();
});

test('a batch can be corrected to zero, deleted or switched to one fish', async ({ app }) => {
  test.setTimeout(150_000);
  const batch = await batchRound(app);
  await tap(batch.less, 2);
  await expect(batch.answer).toHaveText('0 tilapia');
  await expect(batch.sub).toHaveText('AI counted 2 · Adjusted \u22122');
  await expect(batch.less).toBeDisabled();
  await expect.poll(async () => (await batch.stored()).batches[0].adjusted_count).toBe(0);
  await app.reload();
  await expect(batch.answer).toHaveText('0 tilapia');
  await batch.finish.click();
  await expect(app.getByRole('dialog')).toContainText('0 tilapia counted');
  await app.keyboard.press('Escape');
  await expect(app.getByRole('dialog')).toHaveCount(0);

  await app.getByRole('button', { name: 'Delete batch 1' }).click();
  await expect(app.getByRole('dialog')).toContainText('0 fish');
  await app.getByRole('dialog').getByRole('button', { name: /Delete/ }).click();
  await expect(app.locator('.batch-result')).toHaveCount(0);
  expect((await batch.stored()).batches).toEqual([]);

  const other = await batchRound(app);
  await other.more.click();
  await app.getByRole('button', { name: 'Only 1 fish? Check health' }).click();
  await expect(other.stepper).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(async () => { const r = await other.stored(); return [r.batches.length, r.fish.length]; }).toEqual([0, 1]);
});

for (const theme of ['light', 'dark']) {
  test(`a batch photo opens full screen and closes every way (${theme})`, async ({ app, context }) => {
    test.setTimeout(90_000);
    await setTheme(context, theme);
    await batchRound(app);
    const photo = app.locator('.batch-photo-btn');
    const dialog = app.getByRole('dialog');
    await photo.click();
    await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
    await expectSize(dialog.getByRole('button', { name: 'Done' }), 44, 52);
    await expectAxeClean(app, 'photo zoom');
    expect(await app.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
    for (let i = 0; i < 3; i += 1) {
      await app.keyboard.press('Tab');
      expect(await dialog.evaluate((el) => el.contains(document.activeElement)), 'Tab stays inside').toBe(true);
    }
    const image = dialog.getByRole('img');
    const small = await image.boundingBox();
    await dialog.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(async () => (await image.boundingBox()).width).toBeGreaterThan(small.width * 2);
    await dialog.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(async () => (await image.boundingBox()).width).toBeCloseTo(small.width, 0);

    const closers = [
      () => dialog.getByRole('button', { name: 'Done' }).click(),
      () => app.keyboard.press('Escape'),
      () => app.locator('.zoom-stage').click({ position: { x: 195, y: 40 } }),
    ];
    for (const close of closers) {
      if (await dialog.count() === 0) await photo.click();
      await close();
      await expect(dialog).toHaveCount(0);
      await expect(photo).toBeFocused();
    }
  });

  test(`switches, segments and rows work by touch and keyboard (${theme})`, async ({ app, context }) => {
    await setTheme(context, theme);
    await openRoute(app, '/settings?tab=cutoffs', app.getByRole('heading', { name: 'Detection cutoffs' }));
    const checkbox = app.getByRole('checkbox', { name: 'These values were confirmed with BFAR' });
    const wasOn = await checkbox.isChecked();
    await app.locator('.toggle').filter({ hasText: 'confirmed with BFAR' }).click();
    await expect(checkbox).toBeChecked({ checked: !wasOn });
    await checkbox.press('Space');
    await expect(checkbox).toBeChecked({ checked: wasOn });
    expect(await app.locator('.switch-track').first().boundingBox()).toMatchObject({ width: 51, height: 31 });
    await expectAxeClean(app, 'switches and fields');

    await openRoute(app, '/settings?tab=content', app.getByRole('heading', { name: 'Edit help pages' }));
    const radios = app.getByRole('radio');
    await radios.first().focus();
    await app.keyboard.press('ArrowRight');
    await expect(radios.nth(1)).toBeChecked();
    await expect(app.locator('.segmented label').nth(1).locator('.segmented-pill')).toHaveCount(1);
    await expect(app.locator('.segmented-pill')).toHaveCount(1);

    await openRoute(app, '/sample', app.getByRole('button', { name: 'Start scanning' }));
    const details = app.locator('details.round-details');
    const summary = details.locator('summary');
    await summary.focus();
    for (const [key, open] of [['Enter', true], ['Space', false], ['Enter', true]]) {
      await app.keyboard.press(key);
      await expect(details).toHaveJSProperty('open', open);
    }
    await expectAxeClean(app, 'open scan details');
  });
}

test('the cutoffs save bar floats only when there is something to save', async ({ app }) => {
  await openRoute(app, '/settings?tab=cutoffs', app.getByRole('heading', { name: 'Detection cutoffs' }));
  const bar = app.locator('.sticky-actions');
  await expect(bar).toHaveCSS('position', 'static');
  const field = app.locator('#t-det_conf');
  const before = await field.inputValue();
  await field.fill('0.33');
  await expect(bar).toHaveCSS('position', 'sticky');
  await expect(app.getByRole('button', { name: 'Save cutoffs' })).toBeInViewport();
  await field.fill(before);
  await expect(bar).toHaveCSS('position', 'static');
});

test('the fish table fits beside the sidebar on a laptop', async ({ app }) => {
  await app.setViewportSize({ width: 1280, height: 800 });
  await openRoute(app, process.env.TILAPIERS_E2E_COMPLETED, app.locator('#sampled-fish table.data'));
  const { inner, outer } = await app.locator('#sampled-fish .table-wrap').evaluate((el) => ({ inner: el.scrollWidth, outer: el.clientWidth }));
  expect(inner).toBeLessThanOrEqual(outer);
});

test('a long fish list opens and closes in place', async ({ app }) => {
  const more = app.getByRole('button', { name: /See all \d+ fish/ });
  await openRoute(app, process.env.TILAPIERS_E2E_COMPLETED, more);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  const fewer = app.getByRole('button', { name: 'Show fewer' });
  await expect(fewer).toHaveAttribute('aria-expanded', 'true');
  await fewer.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeInViewport();
});

test('the confirm sheet has a grabber and stacked 52px buttons', async ({ app }) => {
  test.setTimeout(90_000);
  const batch = await batchRound(app);
  const sheet = app.getByRole('dialog');
  await batch.finish.click();
  expect(await sheet.locator('.sheet-grabber').boundingBox()).toMatchObject({ width: 36, height: 5 });
  const [first, second] = await Promise.all((await sheet.getByRole('button').all()).map((b) => b.boundingBox()));
  for (const box of [first, second]) expect(box.height).toBeGreaterThanOrEqual(52);
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(second.width).toBe(first.width);
  await app.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(batch.finish).toBeFocused();
  await batch.finish.click();
  await app.locator('.sheet-backdrop').click({ position: { x: 195, y: 40 } });
  await expect(sheet).toHaveCount(0);
  await expect(batch.finish).toBeFocused();
});

test('the main button rests above the tab bar and never covers a field', async ({ app }) => {
  const nav = app.locator('.bottomnav');
  const pages = [
    ['/', app.getByRole('link', { name: 'Start scan', exact: true })],
    ['/ponds/1', app.getByRole('link', { name: 'Start scan for this pond' })],
    ['/sample', app.getByRole('button', { name: 'Start scanning' })],
  ];
  for (const [path, cta] of pages) {
    await openRoute(app, path, cta);
    const box = await cta.boundingBox();
    const bar = await nav.boundingBox();
    expect.soft(box.height, `${path} height`).toBeGreaterThanOrEqual(52);
    expect.soft(box.y, `${path} in the lower part`).toBeGreaterThan(844 * 0.6);
    expect.soft(box.y + box.height, `${path} above the tab bar`).toBeLessThanOrEqual(bar.y);
    expect.soft(await app.evaluate(() => document.scrollingElement.scrollWidth), `${path} width`).toBeLessThanOrEqual(390);
  }
  await app.locator('details.round-details summary').click();
  for (const field of await app.locator('details.round-details').locator('input, textarea').all()) {
    await field.focus();
    const box = await field.boundingBox();
    const cta = await pages[2][1].boundingBox();
    expect.soft(box.y + box.height, 'focused field above the button').toBeLessThanOrEqual(cta.y);
  }
});

test.describe('with motion on', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' }, reducedMotion: 'no-preference' });

  test('only transform and opacity move, and quick taps end in the right state', async ({ app }) => {
    // Records every animated property on every frame, so short animations are not missed.
    await app.addInitScript(() => {
      window.moved = new Set();
      const look = () => {
        for (const animation of document.getAnimations()) {
          for (const frame of animation.effect?.getKeyframes?.() ?? []) {
            for (const [key, value] of Object.entries(frame)) {
              if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key) && value !== undefined) window.moved.add(key);
            }
          }
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const moved = () => app.evaluate(() => [...window.moved]);
    // Instant colour feedback on press is paint only; anything that moves or resizes is not allowed.
    const notAllowed = (keys) => keys.filter((key) => !['transform', 'opacity', 'translate', 'scale', 'rotate'].includes(key) && !/color$/i.test(key));

    await openRoute(app, '/sample', app.getByRole('button', { name: 'Start scanning' }));
    expect(await app.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
    const details = app.locator('details.round-details');
    await tap(details.locator('summary'), 3);
    await expect(details).toHaveJSProperty('open', true);
    await expect.poll(() => app.evaluate(() => document.getAnimations().length)).toBe(0);
    expect(await moved(), 'opening a row slides what is below').toContain('transform');

    const nav = app.locator('.bottomnav');
    for (const name of ['Ponds', 'Settings', 'Home']) await nav.getByRole('link', { name }).click();
    await nav.getByRole('link', { name: 'Ponds' }).click();
    await app.getByRole('main').locator('a[href^="/ponds/"]').first().click();
    await expect(app).toHaveURL(/\/ponds\/\d+$/);
    await app.locator('.topbar').getByRole('link', { name: 'Ponds' }).click();
    await expect(app).toHaveURL(/\/ponds$/);
    await expect.poll(() => app.evaluate(() => getComputedStyle(document.querySelector('.page-transition')).transform)).toBe('none');
    await expect.poll(() => app.evaluate(() => document.getAnimations().length)).toBe(0);
    expect(notAllowed(await moved())).toEqual([]);
  });
});

test('with reduced motion, rows open without animating', async ({ app }) => {
  await openRoute(app, '/sample', app.getByRole('button', { name: 'Start scanning' }));
  const running = await app.evaluate(() => {
    document.querySelector('details.round-details summary').click();
    return document.getAnimations().filter((a) => a.id === 'slide').length;
  });
  expect(running).toBe(0);
  await expect(app.locator('details.round-details')).toHaveJSProperty('open', true);
});
