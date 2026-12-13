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

test('Landing.jsx and Login.jsx are unchanged from HEAD', () => {
  expect(() => git('diff', '--quiet', 'HEAD', '--', 'frontend/src/pages/Landing.jsx', 'frontend/src/pages/Login.jsx')).not.toThrow();
});

test('landing and login CSS rule blocks are unchanged from HEAD', async () => {
  const path = 'frontend/src/styles.css';
  const head = frozenBlocks(git('show', `HEAD:${path}`));
  const current = frozenBlocks(await readFile(resolve(repo, path), 'utf8'));
  expect(head.length).toBeGreaterThan(0);
  expect(current).toEqual(head);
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

async function capture(page, path, theme) {
  const response = await page.goto(path);
  expect(response?.ok()).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  if (path === '/login') {
    await expect(page.getByRole('button', { name: 'Use demo account' })).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((img) => img.decode()));
  });
  return page.screenshot({ animations: 'disabled', fullPage: true, caret: 'hide' });
}

async function changedPixels(page, baseline, current) {
  if (baseline.equals(current)) return 0;
  return page.evaluate(async ([before, after]) => {
    async function decode(png) {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return { width: img.width, height: img.height, pixels: new Uint32Array(data.buffer) };
    }
    const [a, b] = await Promise.all([decode(before), decode(after)]);
    if (a.width !== b.width || a.height !== b.height) {
      return `screenshot dimensions changed from ${a.width}×${a.height} to ${b.width}×${b.height}`;
    }
    let changed = 0;
    for (let i = 0; i < a.pixels.length; i += 1) {
      if (a.pixels[i] !== b.pixels[i]) changed += 1;
    }
    return changed;
  }, [baseline.toString('base64'), current.toString('base64')]);
}

for (const theme of ['dark', 'light']) {
  test.describe(`390x844 ${theme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: theme });

    for (const path of ['/welcome', '/login']) {
      test(`${path} matches the HEAD build pixel for pixel`, async ({ browser, page }) => {
        const head = await browser.newContext({
          baseURL: demoURL, viewport: { width: 390, height: 844 }, colorScheme: theme, reducedMotion: 'reduce',
        });
        try {
          await setTheme(head, theme);
          await serveBaseline(head);
          await setTheme(page.context(), theme);
          const [baseline, current] = await Promise.all([capture(await head.newPage(), path, theme), capture(page, path, theme)]);
          expect(await changedPixels(page, baseline, current), `changed pixels for ${path} in ${theme}`).toBe(0);
        } finally {
          await head.close();
        }
      });
    }
  });
}
