import { expect } from '@playwright/test';
import { apiJSON, demoPhotos, displayMatrix, openRoute, setTheme, test } from './fixtures.js';

test.use({ viewport: { width: 390, height: 844 } });

async function boxOf(locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box;
}

function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function openDraft(page) {
  const fish = page.locator('.fish-card');
  await openRoute(page, process.env.TILAPIERS_E2E_DRAFT, fish);
  return fish;
}

test('the round action bar is one row and clears the photo tiles', async ({ app }) => {
  const fish = await openDraft(app);
  await fish.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  const bar = app.locator('.capture-bar');
  const barBox = await boxOf(bar);
  const add = await boxOf(bar.getByRole('button', { name: 'Add fish' }));
  const finish = await boxOf(bar.getByRole('button', { name: /^Save & finish/ }));
  const more = await boxOf(bar.getByRole('button', { name: 'More round actions' }));
  expect.soft(barBox.height, 'sticky action bar height').toBeLessThan(80);
  expect.soft(Math.abs(add.y + add.height / 2 - (finish.y + finish.height / 2)), 'Add and Finish centers').toBeLessThanOrEqual(1);
  expect.soft(Math.abs(add.y + add.height / 2 - (more.y + more.height / 2)), 'Add and menu centers').toBeLessThanOrEqual(1);
  const tiles = fish.locator('.photo-drop');
  await expect(tiles).toHaveCount(2);
  for (const [index, tile] of (await tiles.all()).entries()) {
    await expect(tile).toBeInViewport();
    expect.soft(overlaps(barBox, await boxOf(tile)), `bar overlaps Side ${index ? 'B' : 'A'}`).toBe(false);
  }
});

test('focused manual measurement inputs clear the action bar, which replaces the tab bar', async ({ app }) => {
  const fish = await openDraft(app);
  await expect(app.locator('.bottomnav')).toBeHidden();
  await fish.getByText('Add weight & length (optional)', { exact: true }).click();
  for (const name of ['Scale weight (g)', 'Ruler total length (cm)']) {
    const input = fish.getByRole('spinbutton', { name });
    await input.focus();
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport({ ratio: 1 });
    const inputBox = await boxOf(input);
    expect.soft(overlaps(inputBox, await boxOf(app.locator('.capture-bar'))), `${name} under action bar`).toBe(false);
  }
});

for (const dismissal of ['Escape', 'outside click']) {
  test(`round ActionMenu returns focus after ${dismissal}`, async ({ app }) => {
    await openDraft(app);
    const trigger = app.getByRole('button', { name: 'More round actions' });
    const item = app.getByRole('menuitem', { name: 'Discard this scan' });
    await trigger.click();
    await expect(item).toBeFocused();
    if (dismissal === 'Escape') {
      await app.keyboard.press('Escape');
    } else {
      // An inert title gives focus return a meaningful check without focus competition.
      await app.locator('.topbar-title').click();
    }
    await expect(item).toBeHidden();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  });
}

test('the account sheet exposes Profile and Log out and returns focus on Escape', async ({ app }) => {
  const trigger = app.getByRole('button', { name: /^Account:/ });
  await openRoute(app, '/', trigger);
  await trigger.click();
  const menu = app.getByRole('menu', { name: /^Account:/ });
  await expect(menu.getByRole('menuitem', { name: 'Profile', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^(Light|Dark) theme$/ })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Log out', exact: true })).toBeVisible();
  await expect(app.getByRole('note').filter({ hasText: 'example ponds' })).toBeVisible();
  await app.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('scan setup keeps Start scanning above closed optional details', async ({ app }) => {
  const start = app.getByRole('button', { name: 'Start scanning' });
  await openRoute(app, '/sample', start);
  await expect(start).toBeInViewport({ ratio: 1 });
  expect(await app.evaluate(() => scrollY)).toBe(0);
  const details = app.locator('details.round-details');
  await expect(details).toHaveJSProperty('open', false);
  const summary = details.locator('summary');
  await expect(summary).toContainText('Days since stocking not set');
  await expect(summary).toContainText('Fish in pond not set');
  for (const label of ['Date', 'Days since stocking', 'Estimated fish in pond', 'Notes (optional)']) {
    await expect(details.getByLabel(label, { exact: true })).toHaveCount(1);
    await expect(details.getByLabel(label, { exact: true })).toBeHidden();
  }
  await expect(details.locator('[role="radiogroup"][aria-label="Lighting"]')).toHaveCount(1);
  await expect(details.locator('[role="radiogroup"][aria-label="Lighting"]')).toBeHidden();
  await summary.click();
  await expect(details.getByLabel('Days since stocking', { exact: true })).toHaveValue('');
  await expect(details.getByLabel('Estimated fish in pond', { exact: true })).toHaveValue('');
});

test('settings lists its sections and the Help pages back link returns to the list', async ({ app }) => {
  const index = app.getByRole('navigation', { name: 'Settings sections' });
  await openRoute(app, '/settings', index);
  const linkLabels = [
    'App updates', 'Backup & restore', 'Help pages', 'Profile',
    'Results & accuracy', 'Detection cutoffs', 'Weight model',
  ];
  await expect(index.getByRole('listitem')).toHaveCount(8);
  for (const label of linkLabels) await expect(index.getByRole('link', { name: label })).toBeVisible();
  const themeRow = index.getByRole('listitem').filter({ hasText: 'Light or dark screen' });
  await expect(themeRow).toBeVisible();
  await expect(themeRow.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible();

  await openRoute(app, '/settings?tab=content', app.getByRole('heading', { name: 'Edit help pages' }));
  await expect(app.getByRole('textbox', { name: 'Content', exact: true })).toBeVisible();
  await app.locator('.topbar').getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(app).toHaveURL(/\/settings$/);
  await expect(index).toBeVisible();
});

test('ConfirmSheet handles Escape, backdrop cancel, focus trap, focus return and confirm', async ({ app }) => {
  const round = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: 1, capture_mode: 'single' } });
  await apiJSON(app.request, 'post', `/rounds/${round.id}/fish`, { data: {} });
  const finishBtn = app.getByRole('button', { name: /^Save & finish/ });
  await openRoute(app, `/rounds/${round.id}`, finishBtn);

  // Primary prompt: Escape cancels and returns focus to trigger
  await finishBtn.click();
  const sheet = app.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('aria-modal', 'true');
  const confirmBtn = sheet.getByRole('button', { name: 'Save & finish' });
  const cancelBtn = sheet.getByRole('button', { name: 'Keep scanning' });
  await expect(confirmBtn).toBeFocused();
  await app.keyboard.press('Tab');
  await expect(cancelBtn).toBeFocused();
  await app.keyboard.press('Tab');
  await expect(confirmBtn).toBeFocused();
  await app.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(finishBtn).toBeFocused();

  // Backdrop click cancels and returns focus
  await finishBtn.click();
  await expect(sheet).toBeVisible();
  await app.locator('.sheet-backdrop').click({ position: { x: 10, y: 10 }, force: true });
  await expect(sheet).toBeHidden();
  await expect(finishBtn).toBeFocused();

  // Danger prompt: focuses Cancel first, traps focus, confirm resolves and deletes round
  const more = app.getByRole('button', { name: 'More round actions' });
  await more.click();
  await app.getByRole('menuitem', { name: 'Discard this scan' }).click();
  await expect(sheet).toBeVisible();
  const dangerCancel = sheet.getByRole('button', { name: 'Cancel' });
  const dangerConfirm = sheet.getByRole('button', { name: 'Discard scan' });
  await expect(dangerCancel).toBeFocused();
  await app.keyboard.press('Tab');
  await expect(dangerConfirm).toBeFocused();
  await app.keyboard.press('Tab');
  await expect(dangerCancel).toBeFocused();
  await dangerConfirm.click();
  await expect(sheet).toBeHidden();
  await expect(app).toHaveURL(/\/ponds\/1$/);
  const check = await app.request.get(`/api/rounds/${round.id}`);
  expect(check.status()).toBe(404);
});

test('top bar theme toggle switches theme and persists to localStorage', async ({ app }) => {
  await setTheme(app.context(), 'light');
  await openRoute(app, '/', app.getByRole('link', { name: 'Start scan', exact: true }));
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'light');
  const toDark = app.locator('.topbar').getByRole('button', { name: 'Switch to dark theme' });
  await expect(toDark).toBeVisible();
  await toDark.click();
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await app.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
  const toLight = app.locator('.topbar').getByRole('button', { name: 'Switch to light theme' });
  await expect(toLight).toBeVisible();
  await toLight.click();
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await app.evaluate(() => localStorage.getItem('theme'))).toBe('light');
});

test('scan setup remembers the last selected pond in localStorage', async ({ app }) => {
  const ponds = await apiJSON(app.request, 'get', '/ponds');
  expect(ponds.length).toBeGreaterThanOrEqual(2);
  const second = ponds[1];
  const start = app.getByRole('button', { name: 'Start scanning' });
  await openRoute(app, '/sample', start);
  const secondRadio = app.getByRole('radiogroup', { name: 'Pond' }).getByRole('radio', { name: new RegExp(second.name) });
  await secondRadio.check({ force: true });
  await expect(secondRadio).toBeChecked();
  await start.click();
  await expect(app).toHaveURL(/\/rounds\/(\d+)$/);
  const createdId = new URL(app.url()).pathname.split('/').pop();
  try {
    expect(await app.evaluate(() => localStorage.getItem('aquascan.lastPond'))).toBe(String(second.id));
    await openRoute(app, '/sample', start);
    await expect(app.getByRole('radiogroup', { name: 'Pond' }).getByRole('radio', { name: new RegExp(second.name) })).toBeChecked();
  } finally {
    await app.request.delete(`/api/rounds/${createdId}`);
  }
});

test('pond page collapses Growth & detailed numbers behind a disclosure', async ({ app }) => {
  await openRoute(app, '/ponds/1', app.getByRole('link', { name: 'Start scan for this pond' }));
  await expect(app.getByRole('region', { name: 'Current pond status' })).toBeVisible();
  await expect(app.getByRole('list', { name: 'Past checks' })).toBeVisible();
  const details = app.locator('details.pond-details');
  await expect(details).toHaveJSProperty('open', false);
  await expect(details.getByRole('heading', { name: 'Harvest readiness criteria' })).toBeHidden();
  await expect(details.getByRole('heading', { name: 'Growth' })).toBeHidden();
  await details.locator('summary').click();
  await expect(details).toHaveJSProperty('open', true);
  await expect(details.getByRole('heading', { name: 'Harvest readiness criteria' })).toBeVisible();
  await expect(details.getByRole('heading', { name: 'Growth' })).toBeVisible();
  await expect(details.getByText('Weight CV', { exact: true })).toBeVisible();
  await expect(details.getByText('Mean K', { exact: true })).toBeVisible();
});

test('non-demo Ponds has one empty-state CTA and a usable menu for a long name', async ({ page }) => {
  const origin = process.env.TILAPIERS_E2E_NON_DEMO;
  const system = await apiJSON(page.request, 'get', '/system', { origin });
  expect(system.demo).toBe(false);
  const demo = await apiJSON(page.request, 'get', '/system');
  await apiJSON(page.request, 'post', '/auth/login', {
    origin, data: { username: demo.demo_accounts[0].username, password: process.env.TILAPIERS_E2E_NON_DEMO_PASSWORD },
  });
  const heading = page.getByRole('heading', { name: 'Your ponds' });
  await openRoute(page, `${origin}/ponds`, heading);
  await expect(page.getByText('No ponds yet', { exact: true })).toBeVisible();
  const addPond = page.getByRole('button', { name: /^Add (?:your first )?pond$/ });
  await expect(addPond).toHaveCount(1);
  await expect.soft(addPond).toHaveAccessibleName('Add pond');
  const account = page.getByRole('button', { name: /^Account:/ });
  await expect(account).not.toHaveAccessibleName(/demo mode/i);
  await account.click();
  await expect(page.getByRole('menu', { name: /^Account:/ })).toBeVisible();
  await expect(page.getByText('Demo mode.', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const name = 'PondWithAnUnbrokenNameLongEnoughToChallengeTheMobileOverflowBehavior1234';
  await addPond.click();
  await page.getByRole('textbox', { name: 'Pond name' }).fill(name);
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect.soft(overflow, 'long pond name causes document overflow').toBe(false);
  const more = page.getByRole('button', { name: `More for ${name}` });
  await expect(more).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeInViewport({ ratio: 1 });
});

test('the seeded draft has a screened side and an empty side', async ({ app }) => {
  const fish = await openDraft(app);
  await expect(fish.getByText('Side A: retake needed.')).toHaveCount(0);
  await expect(fish.getByRole('img', { name: /side A/ })).toHaveAttribute('src', /\/annotated$/);
  await expect(fish.getByText('Side B', { exact: true })).toBeVisible();
});

for (const { viewport, theme } of displayMatrix) {
  test.describe(`${viewport.width}x${viewport.height} ${theme} capture`, () => {
    test.use({ viewport, colorScheme: theme });

    test('screens both real photos and displays manual weight, length and K after blur', async ({ app }) => {
      await setTheme(app.context(), theme);
      // New rounds are automatic; this scenario covers the legacy fixed single-fish capture UI.
      const { id } = await apiJSON(app.request, 'post', '/rounds', { data: { pond_id: 1, capture_mode: 'single' } });
      const empty = app.getByText('No fish yet. Add the first sampled fish.');
      await openRoute(app, `/rounds/${id}`, empty);
      await expect(app.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(app.getByRole('region', { name: 'Batch capture' })).toHaveCount(0);
      await expect(app.locator('label[for="auto-photo-input"]')).toHaveCount(0);
      await app.getByRole('button', { name: 'Add fish' }).click();
      const fish = app.locator('.fish-card');
      await expect(fish.getByRole('heading', { name: 'Fish F01' })).toBeVisible();
      await expect(fish.getByText('Tap to take photo')).toHaveCount(2);

      const announcement = app.locator('main [role="status"][aria-live="polite"]');
      for (const [side, photoPath] of Object.entries(demoPhotos)) {
        await fish.locator(`input[type="file"][id$="-${side}"]`).setInputFiles(photoPath);
        await expect(announcement).toContainText(new RegExp(`side ${side} screened: Skin erosion \\d+%\\.`, 'i'), {
          timeout: 30_000,
        });
        const photo = fish.getByRole('img', { name: new RegExp(`side ${side}`, 'i') });
        await expect(photo).toBeVisible();
        await expect(photo).toHaveAttribute('src', /\/annotated$/);
        await photo.scrollIntoViewIfNeeded();
        await expect.poll(() => photo.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      }

      const result = fish.locator('.fish-result');
      await expect(result).toBeVisible();
      await expect(result.locator('.badge').filter({ hasText: 'Skin erosion' }).locator('.badge-suffix')).toHaveText(/^\d+%$/);
      await expect(result.locator('.badge').filter({ hasText: 'Needs care' })).toBeVisible();
      await expect(result.getByText('1 of 2 photos')).toHaveCount(0);
      await expect(result.locator('.measure')).toHaveCount(0);
      await expect(fish.getByText(/retake needed/i)).toHaveCount(0);

      await fish.getByText('Add weight & length (optional)', { exact: true }).click();
      const weight = fish.getByRole('spinbutton', { name: 'Scale weight (g)' });
      const length = fish.getByRole('spinbutton', { name: 'Ruler total length (cm)' });
      await expect(weight).toHaveValue('');
      await expect(length).toHaveValue('');
      await weight.fill('120');
      await weight.blur();
      await expect(result.locator('.measure')).toContainText('120 g');
      await length.fill('20');
      await length.blur();
      for (const [name, value] of [['Length', '20.0 cm'], ['Weight', '120 g'], ['K', '1.50']]) {
        const row = result.locator('.measure > div').filter({ has: app.getByText(name, { exact: true }) });
        await expect(row.locator('dd')).toHaveText(value);
      }
    });
  });
}

test('a count-only scan does not hide a pond that needs care', async ({ app }) => {
  const json = (body) => (route) => route.fulfill({ json: body });
  const dashboard = await apiJSON(app.request, 'get', '/dashboard');
  const latest = { id: 990, sampled_at: '2026-12-20', status: 'completed', health: 'Count only', n_fish: 12, readiness: 'Insufficient data' };
  const [healthy, sick] = dashboard.ponds.slice(0, 2);
  await app.route('**/api/dashboard', json({ ...dashboard, ponds: [
    { ...healthy, latest: { ...latest, id: 991, health: 'Normal' }, drafts: [] }, { ...sick, latest, drafts: [] },
  ] }));
  await app.route(/\/api\/rounds\/99\d$/, json({ fish: [], batches: [] }));
  await app.route(`**/api/ponds/${sick.pond.id}`, json({ rounds: [
    latest, { ...latest, id: 980, sampled_at: '2026-12-10', health: 'Needs action' },
  ] }));
  const rows = app.getByRole('list', { name: 'Your ponds' }).getByRole('listitem');
  await openRoute(app, '/', app.getByRole('link', { name: 'Start scan', exact: true }));
  await expect(rows.first()).toContainText(sick.pond.name);
  await expect(rows.first()).toContainText('Needs care');
  await expect(rows.first()).toContainText('12 tilapia counted');
});

test('mobile primary scan CTA is reachable above the bottom navigation', async ({ app }) => {
  const start = app.getByRole('link', { name: 'Start scan', exact: true });
  await openRoute(app, '/', start);
  const box = await boxOf(start);
  const viewport = app.viewportSize();
  const navBox = await boxOf(app.locator('.bottomnav'));
  expect(box.height).toBeGreaterThanOrEqual(52);
  expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.6);
  expect(box.y + box.height).toBeLessThanOrEqual(navBox.y);
});
