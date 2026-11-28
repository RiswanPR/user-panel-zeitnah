import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { buildCourseViewError } from './courseUi.js';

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

function readSrc(relPath) {
  return fs.readFileSync(path.resolve(FRONTEND_ROOT, relPath), 'utf8');
}

describe('Phase 3 Hardening Regression Suite', () => {
  it('buildCourseViewError normalizes 401, 403 holds, 404, 429, cancellations, and friendlyMessage', () => {
    const authErr = buildCourseViewError({ response: { status: 401, data: {} } });
    assert.equal(authErr.isAuthError, true);
    assert.equal(authErr.status, 401);

    const holdErr = buildCourseViewError({
      response: {
        status: 403,
        data: {
          feeBlocked: true,
          accessReason: 'Semester fee overdue',
          feeDeadline: '2026-12-01T00:00:00.000Z',
          isExpired: false,
        },
      },
    });
    assert.equal(holdErr.isAccessDenied, true);
    assert.equal(holdErr.feeBlocked, true);
    assert.equal(holdErr.accessReason, 'Semester fee overdue');
    assert.equal(holdErr.message, 'Semester fee overdue');

    const rateErr = buildCourseViewError({ response: { status: 429, data: {} } });
    assert.equal(rateErr.isRateLimited, true);
    assert.match(rateErr.message, /too many requests/i);

    const notFoundErr = buildCourseViewError({ response: { status: 404, data: {} } });
    assert.equal(notFoundErr.isNotFound, true);

    const cancelledErr = buildCourseViewError({ name: 'CanceledError', code: 'ERR_CANCELED' });
    assert.equal(cancelledErr.isCancelled, true);

    const friendly = buildCourseViewError({
      friendlyMessage: 'Gateway timeout. The server took too long to respond.',
    });
    assert.equal(friendly.message, 'Gateway timeout. The server took too long to respond.');
  });

  it('runtime TS/JSX modules: errorCapture, storage cross-tab logout & getApiBaseUrl, and api Error preservation', async () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    const originalNavigator = globalThis.navigator;
    const originalAddEventListener = globalThis.addEventListener;
    const originalRemoveEventListener = globalThis.removeEventListener;
    const originalCustomEvent = globalThis.CustomEvent;
    const listeners = new Map();
    const dispatched = [];
    const localMap = new Map();

    const addListener = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    };
    const removeListener = (type, fn) => {
      listeners.get(type)?.delete(fn);
    };
    class MockCustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    }

    globalThis.addEventListener = addListener;
    globalThis.removeEventListener = removeListener;
    globalThis.CustomEvent = MockCustomEvent;
    globalThis.document = {
      visibilityState: 'visible',
      addEventListener: addListener,
      removeEventListener: removeListener,
    };
    globalThis.window = {
      location: { hostname: 'localhost', pathname: '/courses', href: 'http://localhost:5173/courses' },
      screen: { width: 1280, height: 800 },
      localStorage: {
        get length() { return localMap.size; },
        key(i) { return Array.from(localMap.keys())[i] ?? null; },
        getItem(k) { return localMap.has(k) ? localMap.get(k) : null; },
        setItem(k, v) { localMap.set(k, String(v)); },
        removeItem(k) { localMap.delete(k); },
      },
      addEventListener: addListener,
      removeEventListener: removeListener,
      dispatchEvent(evt) {
        dispatched.push(evt.type);
        for (const fn of listeners.get(evt.type) || []) fn(evt);
        return true;
      },
      CustomEvent: MockCustomEvent,
    };
    if (!globalThis.navigator) {
      globalThis.navigator = { onLine: true, userAgent: 'node-test', language: 'en' };
    }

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
      const errorCapture = await server.ssrLoadModule('/src/utils/errorCapture.ts');
      assert.equal(errorCapture.classifyNetworkError({ status: 403, url: '/courses/123' }), 'USER_ACTION_ERROR');
      assert.equal(errorCapture.classifyNetworkError({ status: 404, url: '/courses/missing' }), 'USER_ACTION_ERROR');
      assert.equal(errorCapture.classifyNetworkError({ status: 429, url: '/courses' }), 'NETWORK_TRANSIENT');

      const storageMod = await server.ssrLoadModule('/src/services/storage.ts');
      assert.equal(storageMod.getApiBaseUrl(), 'http://localhost:3000/api');

      storageMod.storage.setAccessToken('in-mem-jwt');
      storageMod.storage.setSessionExpiresAt(new Date(Date.now() + 60_000).toISOString());
      assert.equal(storageMod.storage.getAccessToken(), 'in-mem-jwt');

      // Simulate cross-tab removal of sessionExpiresAt
      for (const fn of listeners.get('storage') || []) {
        fn({ key: storageMod.STORAGE_KEYS.SESSION_EXPIRES_AT, newValue: null });
      }
      assert.equal(storageMod.storage.getAccessToken(), null);
      assert.ok(dispatched.includes('zeitnah:auth:logout'));

      // Check api interceptor preserves Error prototype and CanceledError name
      const apiMod = await server.ssrLoadModule('/src/services/api.ts');
      const api = apiMod.default;
      const errHandler = api.interceptors.response.handlers[0].rejected;

      await assert.rejects(
        () => errHandler({
          name: 'CanceledError',
          code: 'ERR_CANCELED',
          message: 'canceled',
          config: {},
          __proto__: Error.prototype,
        }),
        (err) => err instanceof Error && err.name === 'CanceledError' && err.isCancelled === true,
      );

      const serverErr = Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { message: 'boom' } },
        config: { url: '/courses', method: 'post', _correlationId: 'cid-1' },
      });
      await assert.rejects(
        () => errHandler(serverErr),
        (err) =>
          err instanceof Error &&
          err.message === 'Request failed with status code 500' &&
          typeof err.friendlyMessage === 'string' &&
          err.correlationId === 'cid-1',
      );
    } finally {
      await server.close();
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
      globalThis.addEventListener = originalAddEventListener;
      globalThis.removeEventListener = originalRemoveEventListener;
      globalThis.CustomEvent = originalCustomEvent;
      if (originalNavigator !== undefined) globalThis.navigator = originalNavigator;
    }
  });

  it('enforces FormData skip, params dedup, per-subscriber useApi isolation, and AuthContext transient refresh resilience', () => {
    const apiSrc = readSrc('src/services/api.ts');
    assert.match(apiSrc, /config\.data instanceof FormData/);
    assert.match(apiSrc, /stableSerialize\(config\.params \|\| \{\}\)/);
    assert.match(apiSrc, /if \(!isTransientFailure\)\s*\{\s*forceLogout\(\)/);

    const useApiSrc = readSrc('src/hooks/useApi.js');
    assert.match(useApiSrc, /pending\.subscribers\.size === 0/);
    assert.match(useApiSrc, /window\.addEventListener\('zeitnah:auth:logout'/);

    const authSrc = readSrc('src/context/AuthContext.tsx');
    assert.match(authSrc, /await storage\.ready\(\)/);
    assert.match(authSrc, /refreshFailedTransiently/);
    assert.match(authSrc, /if \(!isTransient\)\s*\{\s*storage\.clearAuth\(\)/);

    const storageSrc = readSrc('src/services/storage.ts');
    assert.match(storageSrc, /private dirtyKeys = new Set<string>\(\)/);
    assert.match(storageSrc, /public ready\(\): Promise<void>/);
  });

  it('course views, cards, classroom modals, telemetry & error boundaries uphold Phase 3 fixes', () => {
    const myLearningSrc = readSrc('src/pages/learning/MyLearning.jsx');
    assert.match(myLearningSrc, /Number\(minutes\) \|\| 0/);
    assert.match(myLearningSrc, /errorState\.isAuthError/);
    assert.equal(myLearningSrc.includes('window.location.href'), false);

    const coursesSrc = readSrc('src/pages/courses/Courses.jsx');
    assert.match(coursesSrc, /!c\.feeBlocked &&\s*!c\.isExpired/);
    assert.match(coursesSrc, /setCourses\(\[\]\)/);
    assert.match(coursesSrc, /encodeURIComponent\(String\(activeTab\)\.toLowerCase\(\)\)/);

    const navbarSrc = readSrc('src/components/courses/CourseNavbar.jsx');
    assert.match(navbarSrc, /key: "recording"/);

    for (const cardPath of [
      'src/components/courses/CourseCard.jsx',
      'src/components/courses/OnlineCourseCard.jsx',
      'src/components/courses/RecordingCourseCard.jsx',
      'src/components/courses/FeaturedRecordingCard.jsx',
    ]) {
      const cardSrc = readSrc(cardPath);
      assert.equal(cardSrc.includes('role="button"'), false, `${cardPath} must not nest <button> inside role="button"`);
      assert.match(cardSrc, /e\?\.target\?\.closest\?\.\("button, a"\)/);
    }

    const continueSrc = readSrc('src/components/courses/ContinueLearning.jsx');
    assert.equal(continueSrc.includes('<button'), false, 'ContinueLearning role="button" must not wrap nested <button>');

    const videoStageSrc = readSrc('src/components/classroom/VideoStage.jsx');
    assert.match(videoStageSrc, /setNativeError\(null\);\s*setShowEmbeddedAnyway\(false\);/);

    const tabsSrc = readSrc('src/components/classroom/LessonTabs.jsx');
    assert.match(tabsSrc, /\{fileUrl \?/);
    const modalSrc = readSrc('src/components/classroom/ResourcePreviewModal.jsx');
    assert.match(modalSrc, /!fileUrl \?/);

    for (const telemetryFile of [
      'src/utils/errorCapture.ts',
      'src/utils/errorLogger.ts',
      'src/components/common/FeatureErrorBoundary.jsx',
      'src/components/GlobalErrorBoundary.jsx',
      'src/components/ErrorFeedbackModal.jsx',
    ]) {
      const src = readSrc(telemetryFile);
      assert.equal(
        src.includes('https://zeitnahacademy.com/api'),
        false,
        `${telemetryFile} must use getApiBaseUrl() instead of hardcoded prod URL`,
      );
      assert.match(src, /getApiBaseUrl\(\)/);
    }

    const classViewSrc = readSrc('src/pages/courses/ClassView.jsx');
    assert.match(classViewSrc, /class ClassViewErrorBoundary[\s\S]*isChunkLoadError/);
    assert.match(classViewSrc, /ChunkLoadRecoveryFallback/);
  });
});
