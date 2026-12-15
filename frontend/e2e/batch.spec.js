import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { openRoute, test } from './fixtures.js';

const batchPhoto = fileURLToPath(new URL('../../docs/demo-photos/fish5-no-defect-sideA.jpg', import.meta.url));

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`batch capture at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('starts in single-fish mode and counts, annotates and lists a real batch photo', async ({ app }) => {
      const start = app.getByRole('button', { name: 'Start round' });
      await openRoute(app, '/sample', start);
      const modes = app.getByRole('radiogroup', { name: 'Capture mode' });
      await expect(modes.getByRole('radio', { name: 'Single fish' })).toBeChecked();
      const batchMode = modes.getByRole('radio', { name: 'Batch photo' });
      await modes.getByText('Batch photo', { exact: true }).click();
      await expect(batchMode).toBeChecked();
      await app.locator('.pond-pick label').filter({ hasText: 'Pond 1' }).click();
      await start.click();
      await expect(app).toHaveURL(/\/rounds\/\d+$/);

      const capture = app.getByRole('region', { name: 'Batch capture' });
      const takePhoto = capture.locator('label[for="batch-photo-input"]');
      await expect(takePhoto).toHaveText('Take batch photo');
      expect.soft((await takePhoto.boundingBox()).height, 'batch photo target height').toBeGreaterThanOrEqual(44);
      await capture.locator('#batch-photo-input').setInputFiles(batchPhoto);
      await expect(capture.locator('.batch-answer')).toContainText('2 fish counted', { timeout: 60_000 });
      const image = capture.getByRole('img', { name: /Batch photo 1.*2 fish counted/ });
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute('src', /\/annotated$/);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

      const listToggle = capture.getByText('Fish list (2)', { exact: true });
      await expect(listToggle).toBeVisible();
      const fish = capture.locator('ol.batch-fish').getByRole('listitem');
      await expect(fish).toHaveCount(2);
      for (const [index, item] of (await fish.all()).entries()) {
        await expect(item.getByText(`#${index + 1}`, { exact: true })).toBeVisible();
        await expect(item.locator('.badge')).toBeVisible();
        expect.soft((await item.boundingBox()).height, `fish row ${index + 1} height`).toBeGreaterThanOrEqual(44);
      }

      const { scrollWidth, clientWidth } = await app.evaluate(() => ({
        scrollWidth: document.scrollingElement.scrollWidth, clientWidth: document.scrollingElement.clientWidth,
      }));
      expect.soft(scrollWidth, 'document scroll width').toBeLessThanOrEqual(clientWidth);
      const { violations } = await new AxeBuilder({ page: app }).analyze();
      expect(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
        .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(({ target }) => target) })))
        .toEqual([]);
    });
  });
}
