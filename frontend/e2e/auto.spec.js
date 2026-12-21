import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { apiJSON, openRoute, test } from './fixtures.js';

const demo = (name) => fileURLToPath(new URL(`../../docs/demo-photos/${name}`, import.meta.url));
const singleHealthy = demo('fish5-no-defect-sideA.jpg');
const singleRedSores = demo('fish3-red-sores-sideA.jpg');
// Two side-by-side demo fish (fish5 + fish6): the real models route this photo to batch counting.
const twoFishGrid = fileURLToPath(new URL('./assets/auto-grid-2-fish.jpg', import.meta.url));

async function expectTouchTarget(target, name) {
  await expect(target).toBeVisible();
  const { width, height } = await target.boundingBox();
  expect.soft(width, `${name} width`).toBeGreaterThanOrEqual(44);
  expect.soft(height, `${name} height`).toBeGreaterThanOrEqual(44);
}

async function expectCleanLayout(app) {
  const { scrollWidth, clientWidth } = await app.evaluate(() => ({
    scrollWidth: document.scrollingElement.scrollWidth, clientWidth: document.scrollingElement.clientWidth,
  }));
  expect.soft(scrollWidth, 'document scroll width').toBeLessThanOrEqual(clientWidth);
  const { violations } = await new AxeBuilder({ page: app }).analyze();
  expect.soft(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(({ target }) => target) })))
    .toEqual([]);
}

// Reuse the seeded demo pond: extra ponds grow the /sample pond picker and push Start round below the fold.
async function newAutoRound(app) {
  const pond = await apiJSON(app.request, 'get', '/ponds/1').then(({ pond: seeded }) => seeded);
  const round = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: pond.id } });
  expect(round.capture_mode).toBe('auto');
  const capture = app.getByRole('region', { name: 'Take or choose photo' });
  await openRoute(app, `/rounds/${round.id}`, capture);
  return { pond, round, capture, detected: capture.locator('.auto-detected') };
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`automatic capture at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('New round has no Single/Batch toggle and starts an automatic round', async ({ app }) => {
      const start = app.getByRole('button', { name: 'Start scanning' });
      await openRoute(app, '/sample?pond=1', start);
      await expect(app.getByRole('radiogroup', { name: 'Capture mode' })).toHaveCount(0);
      await expect(app.getByRole('radio', { name: 'Single fish' })).toHaveCount(0);
      await expect(app.getByRole('radio', { name: 'Batch photo' })).toHaveCount(0);
      await expect(app.getByText('How will you photograph the fish?')).toHaveCount(0);
      await expect(app.getByText(/automatically screens a single fish for lesions or counts multiple tilapia/)).toBeVisible();
      await expectTouchTarget(start, 'start scanning');
      await start.click();
      await expect(app).toHaveURL(/\/rounds\/(\d+)$/);
      const roundId = new URL(app.url()).pathname.split('/').pop();
      await expect(app.getByRole('region', { name: 'Take or choose photo' })).toBeVisible();
      await expect(app.getByRole('button', { name: 'Add fish' })).toHaveCount(0);
      expect((await apiJSON(app.request, 'get', `/rounds/${roundId}`)).capture_mode).toBe('auto');
      await expectCleanLayout(app);
    });

    test('detects a single fish, then switches to batch and back with one tap each', async ({ app }) => {
      test.setTimeout(120_000);
      const { round, capture, detected } = await newAutoRound(app);
      const takePhoto = capture.locator('label[for="auto-photo-input"]');
      await expect(takePhoto).toHaveText('Take or choose photo');
      await expectTouchTarget(takePhoto, 'auto photo input');
      await expect(app.getByRole('button', { name: /^Save & finish/ })).toBeDisabled();

      await capture.locator('#auto-photo-input').setInputFiles(singleHealthy);
      await expect(detected).toHaveText(/^Detected single fish: Healthy \d+%$/, { timeout: 60_000 });
      const fish = app.locator('.fish-card');
      await expect(fish).toHaveCount(1);
      await expect(fish.getByRole('heading', { name: 'Fish F01' })).toBeVisible();
      await expect(fish.getByRole('img', { name: /side A/i })).toHaveAttribute('src', /\/annotated$/);
      await expect(takePhoto).toHaveText('Take or choose another photo');
      await expect(app.getByRole('button', { name: 'Add fish' })).toHaveCount(0);
      const toBatch = fish.getByRole('button', { name: 'Multiple fish? Count as batch' });
      await expectTouchTarget(toBatch, 'switch to batch');
      await expectCleanLayout(app);

      await toBatch.click();
      await expect(detected).toHaveText(/^Switched to batch photo: \d+ tilapia counted$/, { timeout: 60_000 });
      await expect(app.locator('.fish-card')).toHaveCount(0);
      const batchCard = app.locator('.batch-result');
      await expect(batchCard).toHaveCount(1);
      await expect(batchCard.locator('.batch-answer')).toHaveText(/^\d+ tilapia counted$/);
      await expect(app.getByRole('region', { name: 'Round tilapia count' })).toContainText('Batch total:');
      const toSingle = batchCard.getByRole('button', { name: 'Only 1 fish? Check health' });
      await expectTouchTarget(toSingle, 'switch to single');
      await expect(batchCard.getByRole('button', { name: 'Delete batch 1' })).toBeVisible();
      await expect(app.getByRole('main').getByText(/needs action|0 healthy|0 flagged/i)).toHaveCount(0);
      await expectCleanLayout(app);

      await toSingle.click();
      await expect(detected).toHaveText(/^Switched to single fish:.*Healthy/, { timeout: 60_000 });
      await expect(app.locator('.batch-result')).toHaveCount(0);
      await expect(app.locator('.fish-card')).toHaveCount(1);
      expect((await apiJSON(app.request, 'get', `/rounds/${round.id}`)).fish).toHaveLength(1);

      await app.getByRole('button', { name: /^Save & finish/ }).click();
      const finishSheet = app.getByRole('dialog');
      await expect(finishSheet).toBeVisible();
      await finishSheet.getByRole('button', { name: 'Save & finish' }).click();
      await expect(app.getByRole('heading', { name: 'Sampled fish' })).toBeVisible();
      const completed = await apiJSON(app.request, 'get', `/rounds/${round.id}`);
      expect([completed.status, completed.capture_mode]).toEqual(['completed', 'auto']);
      expect(completed.assessment.summary).toMatchObject({ single_fish_count: 1, tilapia_count: 0 });
    });

    test('detects a multi-fish photo as a batch, mixes in a single fish and completes cleanly', async ({ app }) => {
      test.setTimeout(120_000);
      const { round, pond, capture, detected } = await newAutoRound(app);
      await capture.locator('#auto-photo-input').setInputFiles(twoFishGrid);
      await expect(detected).toHaveText('Detected batch photo: 2 tilapia counted', { timeout: 60_000 });
      const batchCard = app.locator('.batch-result');
      await expect(batchCard).toHaveCount(1);
      const image = batchCard.getByRole('img', { name: 'Batch photo 1: 2 tilapia counted' });
      await expect(image).toHaveAttribute('src', /\/annotated$/);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      await expect(app.getByRole('region', { name: 'Round tilapia count' })).toContainText('Batch total: 2 tilapia counted');
      await expect(app.getByRole('button', { name: /^Save & finish/ })).toBeEnabled();
      await expect(app.getByRole('main').getByText(/needs action|0 healthy|0 flagged/i)).toHaveCount(0);
      await expectCleanLayout(app);

      await capture.locator('#auto-photo-input').setInputFiles(singleRedSores);
      await expect(detected).toHaveText(/^Detected single fish: Red sores \d+%$/, { timeout: 60_000 });
      await expect(app.locator('.batch-result')).toHaveCount(1);
      await expect(app.locator('.fish-card')).toHaveCount(1);
      await expect(app.getByRole('region', { name: 'Round tilapia count' })).toContainText('Batch total: 2 tilapia counted');

      await app.getByRole('button', { name: /^Save & finish/ }).click();
      const sheet = app.getByRole('dialog');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText(/1 single fish\) and batch count \(2 tilapia counted\)/);
      await sheet.getByRole('button', { name: 'Save & finish' }).click();
      await expect(app.getByRole('region', { name: 'Batch photos' })).toBeVisible();
      const completed = await apiJSON(app.request, 'get', `/rounds/${round.id}`);
      expect(completed.status).toBe('completed');
      expect(completed.assessment.summary).toMatchObject({ n_fish: 3, single_fish_count: 1, tilapia_count: 2 });
      await expectCleanLayout(app);

      await openRoute(app, `/ponds/${pond.id}`, app.getByRole('heading', { name: pond.name, exact: true }));
      await expect(app.getByText('2 tilapia counted').first()).toBeVisible();
    });
  });
}

test('legacy single and batch rounds keep their fixed capture UI and reject auto uploads', async ({ app }) => {
  for (const [capture_mode, region, absent] of [['single', null, 'Take or choose photo'], ['batch', 'Batch capture', 'Take or choose photo']]) {
    const round = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: 1, capture_mode } });
    expect(round.capture_mode).toBe(capture_mode);
    await openRoute(app, `/rounds/${round.id}`, region ? app.getByRole('region', { name: region }) : app.getByRole('button', { name: 'Add fish' }));
    await expect(app.getByRole('region', { name: absent })).toHaveCount(0);
    const response = await app.request.post(`/api/rounds/${round.id}/auto-photo`, {
      multipart: { file: { name: 'fish.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) } },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).detail).toMatch(/fixed capture mode/);
  }
});
