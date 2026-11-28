import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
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
  it('renders SafeClassView without TDZ or initial-render ReferenceError', async () => {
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
