import type { NextFunction, Request, Response } from 'express';
import { isOriginAllowed } from '../../config/cors.config';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseRefererOrigin(refererHeader: string | undefined): string | null {
  if (!refererHeader || typeof refererHeader !== 'string') {
    return null;
  }
  try {
    return new URL(refererHeader).origin;
  } catch {
    return null;
  }
}

export type CsrfValidationResult = {
  allowed: boolean;
  reason?: string;
};

/**
 * Validates Origin/Referer and custom-header CSRF protections for browser
 * state-changing requests, especially when HttpOnly cookie authentication is used.
 */
export function validateCsrfRequest(req: Request): CsrfValidationResult {
  const method = String(req.method || 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { allowed: true };
  }

  const rawOriginHeader = req.headers.origin;
  const origin = Array.isArray(rawOriginHeader)
    ? rawOriginHeader[0]
    : rawOriginHeader;
  const rawRefererHeader = req.headers.referer;
  const referer = Array.isArray(rawRefererHeader)
    ? rawRefererHeader[0]
    : rawRefererHeader;

  if (origin !== undefined) {
    if (!origin || origin === 'null' || !isOriginAllowed(origin)) {
      return {
        allowed: false,
        reason: 'Cross-origin request blocked by CSRF Origin policy',
      };
    }
  } else if (referer !== undefined) {
    const refererOrigin = parseRefererOrigin(referer);
    if (!refererOrigin || !isOriginAllowed(refererOrigin)) {
      return {
        allowed: false,
        reason: 'Cross-origin request blocked by CSRF Referer policy',
      };
    }
  }

  const cookies = (req as any).cookies || {};
  const hasAuthCookie = Boolean(
    cookies.token || cookies.accessToken || cookies.refreshToken,
  );
  const authHeader = req.headers.authorization;
  const hasBearerHeader =
    typeof authHeader === 'string' && /^Bearer\s+\S+/i.test(authHeader);

  // When a mutation relies on cookies without a Bearer header, enforce both
  // a verified same/allowed Origin/Referer and a non-simple-request header
  // (except navigator.sendBeacon stop-stream, which cannot attach custom headers
  // and validates Origin + signed stopToken/session).
  if (hasAuthCookie && !hasBearerHeader) {
    if (!origin && !referer) {
      return {
        allowed: false,
        reason: 'Missing Origin or Referer for cookie-authenticated mutation',
      };
    }

    const requestPath = req.originalUrl || req.url || '';
    const normalizedPath = requestPath
      .split('?')[0]
      .split('#')[0]
      .replace(/\/+$/, '');
    const isSendBeaconStopStream =
      method === 'POST' &&
      (normalizedPath === '/api/courses/stop-stream' ||
        normalizedPath === '/courses/stop-stream');

    if (!isSendBeaconStopStream) {
      const hasCustomHeader = Boolean(
        req.headers['x-requested-with'] || req.headers['x-csrf-token'],
      );
      const contentType = String(req.headers['content-type'] || '')
        .toLowerCase()
        .split(';')[0]
        .trim();
      const isJsonContentType = contentType === 'application/json';

      if (!hasCustomHeader && !isJsonContentType) {
        return {
          allowed: false,
          reason: 'Missing CSRF header for cookie-authenticated mutation',
        };
      }
    }
  }

  return { allowed: true };
}

export function csrfOriginMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const result = validateCsrfRequest(req);
  if (!result.allowed) {
    res.status(403).json({
      success: false,
      code: 'CSRF_BLOCKED',
      message: result.reason,
      timestamp: new Date().toISOString(),
    });
    return;
  }
  next();
}
