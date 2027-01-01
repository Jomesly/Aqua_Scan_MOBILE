import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoURL, setTheme } from './fixtures.js';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const postcss = createRequire(import.meta.resolve('vite'))('postcss');

function frozenBlocks(css) {
  const blocks = [];
  postcss.parse(css).walk((node) => {
    const frozenSelector = node.type === 'rule' && /\.(?:lp(?:-[\w-]+)?|login-[\w-]+)(?![\w-])/.test(node.selector);
    const frozenAnimation = node.type === 'atrule' && node.name === 'keyframes' && /^(lp|login)-/.test(node.params);
    if (!frozenSelector && !frozenAnimation) return;
    const context = [];
    for (let parent = node.parent; parent?.type === 'atrule'; parent = parent.parent) {
      context.unshift(`@${parent.name} ${parent.params}`);
    }
    blocks.push({ context, block: css.slice(node.source.start.offset, node.source.end.offset) });
  });
  return blocks;
}

test('landing and login CSS rule blocks are unchanged from 55a0a16', async () => {
  const path = 'frontend/src/styles.css';
  const baseline = frozenBlocks(git('show', `55a0a16:${path}`));
  const current = frozenBlocks(await readFile(resolve(repo, path), 'utf8'));
  expect(baseline.length).toBeGreaterThan(0);
  expect(current).toEqual(baseline);
});

const contentTypes = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
};

async function serveBaseline(context) {
  const dist = process.env.TILAPIERS_E2E_BASELINE;
  await context.route(`${demoURL}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    // Keep auth and the demo system response identical on both builds.
    if (pathname.startsWith('/api/')) return route.continue();
    const relative = ['/welcome', '/login'].includes(pathname) ? 'index.html' : pathname.slice(1);
    const file = resolve(dist, relative);
    if (!file.startsWith(`${dist}${sep}`)) return route.abort();
    return route.fulfill({ path: file, contentType: contentTypes[extname(file)] });
  });
}

async function captureStructure(page, path, theme) {
  const response = await page.goto(path);
  expect(response?.ok()).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  if (path === '/login') {
    await expect(page.getByRole('button', { name: 'Use demo account' })).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  return page.locator('#root').evaluate((root) => {
    function elementTree(element) {
      const children = element.matches('svg.fish-mark') ? [] : Array.from(element.children, elementTree);
      return [element.localName, element.getAttribute('class'), children];
    }
    return elementTree(root);
  });
}

for (const theme of ['dark', 'light']) {
  test.describe(`390x844 ${theme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: theme });

    for (const path of ['/welcome', '/login']) {
      test(`${path} matches the 55a0a16 tag and class tree`, async ({ browser, page }) => {
        const baselineContext = await browser.newContext({
          baseURL: demoURL, viewport: { width: 390, height: 844 }, colorScheme: theme, reducedMotion: 'reduce',
        });
        try {
          await setTheme(baselineContext, theme);
          await serveBaseline(baselineContext);
          await setTheme(page.context(), theme);
          const baselinePage = await baselineContext.newPage();
          const [baseline, current] = await Promise.all([
            captureStructure(baselinePage, path, theme), captureStructure(page, path, theme),
          ]);
          expect(current).toEqual(baseline);
        } finally {
          await baselineContext.close();
        }
      });
    }
  });
}
