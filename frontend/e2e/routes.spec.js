import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { join } from 'node:path';
import { displayMatrix, loginDemo, openRoute, setTheme, test } from './fixtures.js';

const routes = [
  { label: '/', path: () => '/', ready: (page) => page.getByRole('link', { name: 'Start scan', exact: true }) },
  { label: '/sample', path: () => '/sample', ready: (page) => page.getByRole('button', { name: 'Start scanning' }) },
  { label: 'active draft', path: () => process.env.TILAPIERS_E2E_DRAFT, ready: (page) => page.getByRole('heading', { name: 'Fish F01' }) },
  { label: '/rounds/5 (completed)', path: () => process.env.TILAPIERS_E2E_COMPLETED, ready: (page) => page.getByRole('region', { name: 'Round result' }) },
  { label: '/ponds', path: () => '/ponds', ready: (page) => page.getByRole('heading', { name: 'Your ponds' }) },
  { label: '/ponds/1', path: () => '/ponds/1', ready: (page) => page.getByRole('link', { name: 'Start scan for this pond' }) },
  { label: '/settings', path: () => '/settings', ready: (page) => page.getByRole('navigation', { name: 'Settings sections' }) },
  { label: '/settings?tab=cutoffs', path: () => '/settings?tab=cutoffs', ready: (page) => page.getByRole('button', { name: 'Save cutoffs' }) },
  { label: '/evaluation', path: () => '/evaluation', ready: (page) => page.getByRole('heading', { name: /How well does Tilapiers agree/ }) },
  { label: '/profile', path: () => '/profile', ready: (page) => page.getByRole('textbox', { name: /name/i }) },
];

const copyRoutes = [
  { path: '/welcome', public: true, ready: (page) => page.getByRole('heading', { level: 1 }) },
  { path: '/login', public: true, ready: (page) => page.getByRole('button', { name: 'Use demo account' }) },
  { path: '/review', ready: (page) => page.getByRole('link', { name: 'Start scan', exact: true }) },
  { path: '/maintenance', ready: (page) => page.getByRole('navigation', { name: 'Settings sections' }) },
  { path: '/faqs', ready: (page) => page.getByRole('heading', { name: 'Frequently asked questions' }) },
  { path: '/about', ready: (page) => page.getByRole('heading', { name: 'About Tilapiers' }) },
  { path: '/settings?tab=weight', ready: (page) => page.getByRole('button', { name: 'Fit weight model' }) },
  { path: '/settings?tab=backup', ready: (page) => page.getByLabel('Backup file') },
  { path: '/settings?tab=content', ready: (page) => page.getByRole('heading', { name: 'Edit help pages' }) },
  { path: '/no-such-route', ready: (page) => page.getByText('Page not found', { exact: true }) },
];

async function checkCopyAndAccessibility(page) {
  expect.soft(await page.evaluate(() => document.body.innerText), 'visible page uses retired copy')
    .not.toMatch(/technician|sampling board|measuring board|board off|no board/i);
  const { violations } = await new AxeBuilder({ page }).analyze();
  const severe = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
  expect.soft(severe.map(({ id, impact, nodes }) => ({
    id, impact, targets: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  })), 'serious or critical axe violations').toEqual([]);
  return severe;
}

function auditLayout() {
  const { scrollWidth, clientWidth } = document.documentElement;
  const selector = 'a, button, input, select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="radio"]';
  const shrunken = [];

  function visible(element, box) {
    return element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      box.width > 0 && box.height > 0 && box.bottom + scrollY > 0;
  }

  for (const element of document.querySelectorAll(selector)) {
    if (element.matches(':disabled') || element.closest('[aria-disabled="true"], [inert]')) continue;
    if (element.matches('a') && element.closest('p') && getComputedStyle(element).display === 'inline') continue;
    // These native controls are visually replaced by their associated, tappable labels.
    let target = element;
    if (element.matches('input') && getComputedStyle(element).opacity === '0' && element.labels?.length) {
      target = element.labels[0];
    }
    const box = target.getBoundingClientRect();
    if (!visible(target, box) || (box.width >= 44 && box.height >= 44)) continue;
    const name = (element.getAttribute('aria-label') || element.labels?.[0]?.innerText || target.textContent || element.id)
      .trim().replace(/\s+/g, ' ');
    shrunken.push(`${element.localName} ${name}: ${box.width.toFixed(2)} × ${box.height.toFixed(2)}`);
  }

  const primary = [...document.querySelectorAll('.btn.primary')]
    .filter((element) => visible(element, element.getBoundingClientRect()))
    .map((element) => element.textContent.trim());
  return { scrollWidth, clientWidth, shrunken, primary };
}

for (const { viewport, theme } of displayMatrix) {
  test.describe(`${viewport.width}x${viewport.height} ${theme}`, () => {
    test.use({ viewport, colorScheme: theme });

    for (const [index, route] of routes.entries()) {
      test(`${route.label} meets layout and accessibility requirements`, async ({ app }, testInfo) => {
        await setTheme(app.context(), theme);
        await openRoute(app, route.path(), route.ready(app));
        await expect(app.locator('html')).toHaveAttribute('data-theme', theme);
        if (route.label === '/sample') {
          await expect(app.getByRole('radiogroup', { name: 'Photo source' })).toHaveCount(0);
          await expect(app.locator('a[href*="board.pdf"]')).toHaveCount(0);
          if (viewport.width === 390) {
            await expect(route.ready(app)).toBeInViewport({ ratio: 1 });
            expect(await app.evaluate(() => scrollY)).toBe(0);
          }
        }
        if (route.label === '/settings') {
          await expect(route.ready(app).getByRole('link', { name: /sampling board/i })).toHaveCount(0);
        }
        if (route.label === '/evaluation') {
          await expect(app.getByRole('heading', { name: 'Measurement error' })).toHaveCount(0);
        }
        await app.screenshot({
          path: join(process.env.TILAPIERS_E2E_TEMP, 'matrix', `${viewport.width}-${theme}-${index}.png`),
          animations: 'disabled',
        });

        const layout = await app.evaluate(auditLayout);
        expect.soft(layout.scrollWidth, 'document scroll width').toBeLessThanOrEqual(layout.clientWidth);
        expect.soft(layout.shrunken, 'interactive targets smaller than 44 ? 44').toEqual([]);
        expect.soft(layout.primary.length, `visible primary buttons: ${layout.primary.join(', ')}`).toBeLessThanOrEqual(1);

        const severe = await checkCopyAndAccessibility(app);
        await testInfo.attach('matrix-checks', {
          contentType: 'application/json',
          body: JSON.stringify({
            overflow: layout.scrollWidth > layout.clientWidth,
            touch: layout.shrunken,
            primary: layout.primary,
            axe: severe.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) })),
          }),
        });
      });
    }

    for (const route of copyRoutes) {
      test(`${route.path} has current copy and no serious accessibility violations`, async ({ page }) => {
        if (!route.public) await loginDemo(page.request);
        await setTheme(page.context(), theme);
        await openRoute(page, route.path, route.ready(page));
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await checkCopyAndAccessibility(page);
      });
    }
  });
}
