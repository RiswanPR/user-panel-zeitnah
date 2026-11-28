import { nativeApp } from './app';

export interface DeepLinkRoute {
  path: string;
  params?: Record<string, string>;
}

const ALLOWED_DEEPLINK_HOSTS = new Set([
  'zeitnahacademy.com',
  'zeitnah.com',
  'localhost',
  '127.0.0.1',
]);

function isAllowedDeepLinkHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    ALLOWED_DEEPLINK_HOSTS.has(host) ||
    host.endsWith('.zeitnahacademy.com') ||
    host.endsWith('.zeitnah.com')
  );
}

function normalizeSafeInternalRoute(candidate: string): string | null {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\\') || /[\u0000-\u001f]/.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (normalized.startsWith('//') || /^\/[a-z][a-z0-9+.-]*:/i.test(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Parses deep link URLs (e.g. zeitnah://courses/class/123 or https://zeitnahacademy.com/network/spaces/design-cohort)
 * and returns the internal SPA route after validating the protocol and host.
 */
export function parseDeepLink(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'zeitnah:') {
      const joinedPath = url.hostname
        ? `/${url.hostname}${url.pathname === '/' ? '' : url.pathname}`
        : url.pathname;
      return normalizeSafeInternalRoute(`${joinedPath}${url.search}${url.hash}`);
    }
    if (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      isAllowedDeepLinkHost(url.hostname)
    ) {
      return normalizeSafeInternalRoute(`${url.pathname}${url.search}${url.hash}`);
    }
    return null;
  } catch {
    if (trimmed.startsWith('zeitnah://')) {
      return normalizeSafeInternalRoute(trimmed.replace('zeitnah://', '/'));
    }
    return null;
  }
}

/**
 * Initializes deep link listener and routes to React Router navigate function
 */
export function initDeepLinks(navigate: (path: string) => void): () => void {
  return nativeApp.onAppUrlOpen((url) => {
    const internalPath = parseDeepLink(url);
    if (internalPath) {
      console.log(`[DeepLink] Routing to: ${internalPath}`);
      navigate(internalPath);
    }
  });
}
