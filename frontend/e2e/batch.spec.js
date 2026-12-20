import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { apiJSON, openRoute, test } from './fixtures.js';

// A large fish on the right and a second fish partially visible on the left.
const batchPhoto = fileURLToPath(new URL('../../docs/demo-photos/fish4-red-sores-sideA.jpg', import.meta.url));

async function expectTouchTarget(target, name) {
  await expect(target).toBeVisible();
  const { width, height } = await target.boundingBox();
  expect.soft(width, `${name} width`).toBeGreaterThanOrEqual(44);
  expect.soft(height, `${name} height`).toBeGreaterThanOrEqual(44);
}

async function expectBatchView(app) {
  await expect(app.getByRole('main').getByText(/not screened|0 healthy|0 flagged|needs action/i)).toHaveCount(0);
  const { scrollWidth, clientWidth } = await app.evaluate(() => ({
    scrollWidth: document.scrollingElement.scrollWidth, clientWidth: document.scrollingElement.clientWidth,
  }));
  expect.soft(scrollWidth, 'document scroll width').toBeLessThanOrEqual(clientWidth);
  const { violations } = await new AxeBuilder({ page: app }).analyze();
  expect.soft(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(({ target }) => target) })))
    .toEqual([]);
}

async function expectNumberedFish(section) {
  await expectTouchTarget(section.locator('summary').filter({ hasText: 'Fish list (2)' }), 'fish list disclosure');
  const fish = section.locator('ol.batch-fish').getByRole('listitem');
  await expect(fish).toHaveCount(2);
  for (const [index, item] of (await fish.all()).entries()) {
    await expect(item.getByText(`#${index + 1}`, { exact: true })).toBeVisible();
    await expect(item.locator('.badge')).toContainText('Tilapia');
    await expect(item.locator('.badge-suffix')).toHaveText(/^(?:4[5-9]|[5-9]\d|100)%$/);
  }
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`batch capture at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('counts and lists tilapia in draft, completed and pond views', async ({ app }) => {
      test.setTimeout(90_000);
      const pond = await apiJSON(app.request, 'post', '/ponds', { data: { name: `Batch QA ${viewport.width}` } });
      const start = app.getByRole('button', { name: 'Start round' });
      await openRoute(app, `/sample?pond=${pond.id}`, start);
      const modes = app.getByRole('radiogroup', { name: 'Capture mode' });
      await expect(modes.getByRole('radio', { name: 'Single fish' })).toBeChecked();
      const batchMode = modes.getByRole('radio', { name: 'Batch photo' });
      const batchModeTarget = modes.locator('label').filter({ hasText: 'Batch photo' });
      await expectTouchTarget(batchModeTarget, 'batch mode selection');
      await batchModeTarget.click();
      await expect(batchMode).toBeChecked();
      await expectTouchTarget(start, 'start round');
      await start.click();
      await expect(app).toHaveURL(/\/rounds\/\d+$/);

      const capture = app.getByRole('region', { name: 'Batch capture' });
      const takePhoto = capture.locator('label[for="batch-photo-input"]');
      await expect(takePhoto).toHaveText('Take batch photo');
      await expectTouchTarget(takePhoto, 'batch photo input');
      await capture.locator('#batch-photo-input').setInputFiles(batchPhoto);
      await expect(capture.locator('.batch-answer')).toHaveText('2 tilapia counted', { timeout: 60_000 });
      await expect(app.getByRole('region', { name: 'Round tilapia count' })).toContainText('Round total: 2 tilapia counted');
      const image = capture.getByRole('img', { name: 'Batch photo 1: 2 tilapia counted' });
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute('src', /\/annotated$/);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

      await expectNumberedFish(capture);
      await expectTouchTarget(capture.getByRole('button', { name: 'Delete batch 1' }), 'delete batch');
      const finish = app.getByRole('button', { name: /^Finish/ });
      await expectTouchTarget(finish, 'finish round');
      await expectBatchView(app);

      app.once('dialog', (dialog) => dialog.accept());
      await finish.click();
      const completed = app.getByRole('region', { name: 'Batch photos' });
      await expect(completed.locator('.batch-answer').first()).toHaveText('2 tilapia counted');
      await expectNumberedFish(completed);
      await expectTouchTarget(app.getByRole('link', { name: 'Export this round (CSV)' }), 'export batch round');
      await expectBatchView(app);

      const roundPath = new URL(app.url()).pathname;
      const stored = await apiJSON(app.request, 'get', roundPath);
      const legacyPhoto = { cls: 'Red sores', conf: 0.92 };
      // Replay the legacy photo fields that older stored batch rows can still carry in either API.
      await app.route(`**/api${roundPath}`, (route) => route.fulfill({ json: {
        ...stored,
        fish: stored.fish.map((f) => ({ ...f, ...legacyPhoto, photos: f.photos.map((p) => ({
          ...p, top: legacyPhoto, batch: { ...p.batch, status: 'Flagged' },
        })) })),
      } }));
      await openRoute(app, roundPath, completed);
      await expectNumberedFish(completed);
      await expect(completed.getByText('Red sores', { exact: true })).toHaveCount(0);

      await openRoute(app, `/ponds/${pond.id}`, app.getByRole('heading', { name: pond.name, exact: true }));
      await expect(app.getByText('Health: Count only', { exact: true }).first()).toBeVisible();
      await expect(app.getByText('2 tilapia counted', { exact: true })).toBeVisible();
      await expect(app.getByText(/^No weighed sampling rounds yet\./)).toBeVisible();
      await expectBatchView(app);
    });
  });
}
