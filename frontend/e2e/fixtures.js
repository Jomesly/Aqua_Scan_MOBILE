import { expect, test as base } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const demoPort = Number(process.env.TILAPIERS_E2E_PORT || 8768);
export const demoURL = `http://127.0.0.1:${demoPort}`;
export const demoPhotos = Object.fromEntries(['A', 'B'].map((side) => [
  side, fileURLToPath(new URL(`../../docs/demo-photos/fish1-skin-erosion-side${side}.jpg`, import.meta.url)),
]));

export async function apiJSON(api, method, path, options) {
  const { origin = '', ...requestOptions } = options ?? {};
  const response = await api[method](`${origin}/api${path}`, requestOptions);
  // Login failures report the status only. Never include the payload or session headers.
  if (!response.ok()) throw new Error(`${method.toUpperCase()} /api${path} returned HTTP ${response.status()}`);
  return response.json();
}

export async function loginDemo(api) {
  const system = await apiJSON(api, 'get', '/system');
  if (!system.demo || !system.demo_accounts?.length) throw new Error('Demo login is unavailable');
  await apiJSON(api, 'post', '/auth/login', { data: system.demo_accounts[0] });
}

export const displayMatrix = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
].flatMap((viewport) => ['dark', 'light'].map((theme) => ({ viewport, theme })));

export async function setTheme(context, theme) {
  await context.addInitScript((value) => localStorage.setItem('theme', value), theme);
}

export async function openRoute(page, path, ready) {
  const response = await page.goto(path);
  expect(response?.ok(), `HTTP response for ${path}`).toBe(true);
  await expect(page.getByRole('main')).toBeVisible();
  await expect(ready).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

export const test = base.extend({
  app: async ({ page }, use) => {
    // page.request shares the browser context's cookies.
    await loginDemo(page.request);
    await use(page);
  },
});
