import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { apiJSON, openRoute, test } from './fixtures.js';

// Two whole demo fish side by side (fish5 + fish6).
const batchPhoto = fileURLToPath(new URL('./assets/auto-grid-2-fish.jpg', import.meta.url));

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
  await section.locator('summary').filter({ hasText: 'Fish list (2)' }).click();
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
      // Legacy fixed batch rounds (created before automatic capture) must keep working unchanged.
      const legacy = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: pond.id, capture_mode: 'batch' } });
      const capture = app.getByRole('region', { name: 'Batch capture' });
      await openRoute(app, `/rounds/${legacy.id}`, capture);
      await expect(app.locator('label[for="auto-photo-input"]')).toHaveCount(0);
      await expect(app.getByRole('button', { name: /Multiple fish\? Count as batch|Only 1 fish\?/ })).toHaveCount(0);
      const takePhoto = capture.locator('label[for="batch-photo-input"]');
      await expect(takePhoto).toHaveText('Take batch photo');
      await expectTouchTarget(takePhoto, 'batch photo input');
      await capture.locator('#batch-photo-input').setInputFiles(batchPhoto);
      await expect(capture.locator('.batch-answer')).toHaveText('2 tilapia counted', { timeout: 60_000 });
      await expect(app.getByRole('region', { name: 'Round tilapia count' })).toContainText('Scan total: 2 tilapia counted');
      const image = capture.getByRole('img', { name: 'Batch photo 1: 2 tilapia counted' });
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute('src', /\/annotated$/);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

      await expectNumberedFish(capture);
      await expectTouchTarget(capture.getByRole('button', { name: 'Delete batch 1' }), 'delete batch');
      const finish = app.getByRole('button', { name: /^Save & finish/ });
      await expectTouchTarget(finish, 'finish round');
      await expectBatchView(app);

      await finish.click();
      const sheet = app.getByRole('dialog');
      await expect(sheet).toBeVisible();
      await sheet.getByRole('button', { name: 'Save & finish' }).click();
      const completed = app.getByRole('region', { name: 'Batch photos' });
      await expect(completed.locator('.batch-answer').first()).toHaveText('2 tilapia counted');
      await expectNumberedFish(completed);
      await expectTouchTarget(app.getByRole('link', { name: 'Export this scan (CSV)' }), 'export batch round');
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
      await expect(app.getByText('2 tilapia counted', { exact: true }).first()).toBeVisible();
      const details = app.locator('details.pond-details');
      await expect(details).toHaveJSProperty('open', false);
      await expect(app.getByText(/^No weighed scans yet\./)).toBeHidden();
      await details.locator('summary').click();
      await expect(app.getByText(/^No weighed scans yet\./)).toBeVisible();
      await expectBatchView(app);
    });
  });
}
