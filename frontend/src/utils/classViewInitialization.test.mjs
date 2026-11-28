import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { buildClassLoadError } from './courseUi.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '../..');

const externalizeNodeModulesPlugin = {
  name: 'externalize-node-modules',
  enforce: 'pre',
  resolveId(id) {
    if (
      !id.startsWith('.') &&
      !id.startsWith('/') &&
      !id.startsWith('\0') &&
      !id.startsWith('virtual:')
    ) {
      return { id, external: true };
    }
    return null;
  },
};

describe('ClassView Initialization & Error Handling Regression', () => {
  it('renders SafeClassView via SSR without TDZ or initial-render ReferenceError', async () => {
    const server = await createServer({
      root: FRONTEND_ROOT,
      configFile: false,
      plugins: [externalizeNodeModulesPlugin, react()],
      server: { middlewareMode: true },
      optimizeDeps: { noDiscovery: true },
      appType: 'custom',
      logLevel: 'silent',
    });

    try {
      const [
        { default: SafeClassView },
        { AuthContext },
        { ToastProvider },
      ] = await Promise.all([
        server.ssrLoadModule('/src/pages/courses/ClassView.jsx'),
        server.ssrLoadModule('/src/context/AuthContext.tsx'),
        server.ssrLoadModule('/src/components/ui/Toast.jsx'),
      ]);

      const element = React.createElement(
        MemoryRouter,
        { initialEntries: ['/courses/class/6aaac7d919bf358f46d4d8c7'] },
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: { id: 'user-1', userId: 'user-1', email: 'student@example.com', role: 'student', primaryRole: 'student' },
              loading: false,
            },
          },
          React.createElement(
            ToastProvider,
            null,
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: '/courses/class/:classId',
                element: React.createElement(SafeClassView),
              }),
            ),
          ),
        ),
      );

      const html = renderToString(element);
      assert.match(html, /Preparing studio workspace\.\.\./);
      assert.doesNotMatch(html, /Something interrupted your lesson/);
      assert.doesNotMatch(html, /We couldn&#x27;t initialize this learning session/);
    } finally {
      await server.close();
    }
  });

  it('mounts SafeClassView in real React DOM (Chromium) executing all hooks/effects without ErrorBoundary crash', async () => {
    const devServer = await createServer({
      root: FRONTEND_ROOT,
      server: { port: 0, strictPort: false, host: '127.0.0.1' },
      logLevel: 'silent',
    });
    await devServer.listen();
    const address = devServer.httpServer.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      const pageErrors = [];
      const boundaryErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error' && msg.text().includes('ClassView ErrorBoundary')) {
          boundaryErrors.push(msg.text());
        }
      });

      const payload = Buffer.from(
        JSON.stringify({
          userId: 'u-dom-1',
          email: 'student@example.com',
          role: 'student',
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString('base64url');

      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.includes('/api/auth/refresh-token')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              accessToken: `h.${payload}.s`,
              sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
            }),
          });
        }
        if (url.includes('/api/auth/me')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              user: { _id: 'u-dom-1', userId: 'u-dom-1', name: 'Test Student', email: 'student@example.com', role: 'student' },
            }),
          });
        }
        if (url.includes('/api/profile/me')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ user: { _id: 'u-dom-1', name: 'Test Student' } }),
          });
        }
        if (url.includes('/api/courses/class/6aaac7d919bf358f46d4d8c7')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              purchased: true,
              course: { _id: 'course-1', name: 'BIM Mastery', type: 'Recording' },
              chapter: { title: 'Module 1', uniqueCode: 'M1' },
              class: {
                _id: '6aaac7d919bf358f46d4d8c7',
                title: 'Intro Lesson Loaded',
                duration: '12:00',
                videoSource: 's3',
                exercises: [],
              },
              progress: {
                classProgress: { progressPercent: 40, lastPositionSeconds: 30 },
                learningProgress: { totalClasses: 3, completedClasses: 1, completionPercent: 33 },
              },
            }),
          });
        }
        if (url.includes('/api/courses/video/')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ playbackUrl: 'https://example.com/lesson.mp4' }),
          });
        }
        if (url.includes('/api/courses/course-1/chapters/M1/classes')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              classes: [{ _id: '6aaac7d919bf358f46d4d8c7', title: 'Intro Lesson Loaded', duration: '12:00' }],
            }),
          });
        }
        if (url.includes('/api/courses/course-1/chapters')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              chapters: [
                {
                  uniqueCode: 'M1',
                  title: 'Module 1',
                  classes: [{ _id: '6aaac7d919bf358f46d4d8c7', title: 'Intro Lesson Loaded', duration: '12:00' }],
                },
              ],
            }),
          });
        }
        if (url.includes('/api/courses/start-stream')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, stopToken: 'stop-tok' }),
          });
        }
        if (url.includes('/api/')) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        }
        return route.continue();
      });

      await page.addInitScript(() => {
        localStorage.setItem('sessionExpiresAt', new Date(Date.now() + 3600000).toISOString());
      });

      await page.goto(`${baseUrl}/courses/class/6aaac7d919bf358f46d4d8c7`, {
        waitUntil: 'domcontentloaded',
      });

      await page.locator('h1', { hasText: 'Intro Lesson Loaded' }).first().waitFor({ timeout: 10000 });
      const bodyText = await page.locator('body').textContent();
      assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
      assert.equal(boundaryErrors.length, 0, `ClassViewErrorBoundary triggered: ${boundaryErrors.join('; ')}`);
      assert.ok(!bodyText.includes('Something interrupted your lesson'));
      assert.ok(bodyText.includes('Intro Lesson Loaded'));

      // Also verify 403 fee-hold renders structured recovery card instead of generic crash
      await page.route('**/api/courses/class/fee-hold-class', async (route) => {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            feeBlocked: true,
            accessStatus: 'denied_fee',
            accessReason: 'Installment #2 pending settlement',
            courseId: 'course-1',
          }),
        });
      });

      await page.goto(`${baseUrl}/courses/class/fee-hold-class`, { waitUntil: 'domcontentloaded' });
      await page.locator('h2', { hasText: 'Course Access On Hold' }).waitFor({ timeout: 10000 });
      const holdText = await page.locator('body').textContent();
      assert.ok(holdText.includes('Installment #2 pending settlement'));
      assert.equal(boundaryErrors.length, 0);
    } finally {
      await browser.close();
      await devServer.close();
    }
  });

  it('buildClassLoadError classifies 401, auth cancellations, and generic cancellations cleanly', () => {
    const unauthorized = buildClassLoadError({
      response: { status: 401, data: { message: 'Device session expired' } },
    });
    assert.equal(unauthorized.isAuthError, true);
    assert.equal(unauthorized.isCancelled, false);
    assert.equal(unauthorized.message, 'Device session expired');

    const authCancel = buildClassLoadError({
      __CANCEL__: true,
      message: 'Authentication session expired',
    });
    assert.equal(authCancel.isAuthError, true);
    assert.equal(authCancel.isCancelled, false);
    assert.match(authCancel.message, /login session has expired/i);

    const genericCancel = buildClassLoadError({
      isCancelled: true,
      friendlyMessage: 'Request cancelled to prevent duplicates.',
    });
    assert.equal(genericCancel.isAuthError, false);
    assert.equal(genericCancel.isCancelled, true);
    assert.match(genericCancel.message, /interrupted before it finished/i);
  });
});
