import { BadRequestException } from '@nestjs/common';

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Class-transformer helper that coerces empty/whitespace strings into `undefined`
 * so optional `@IsUrl` fields ignore blank form inputs instead of returning 400.
 */
export function emptyStringToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Class-transformer helper that coerces empty strings into `undefined` for optional numbers/dates.
 */
export function emptyOrNullToUndefined({ value }: { value: unknown }): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
}

/**
 * Strict check requiring an absolute http:// or https:// URL with a valid hostname.
 * Blocks javascript:, data:, vbscript:, file:, protocol-relative //, and control characters.
 */
export function isSafeHttpUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed) || trimmed.startsWith('//')) {
    return false;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Validates an optional URL value in service methods (for defense-in-depth beyond DTO pipes).
 */
export function assertOptionalSafeHttpUrl(
  raw: unknown,
  fieldLabel = 'URL',
  maxLength = 2048,
): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldLabel} must be a valid http(s) URL`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldLabel} must not exceed ${maxLength} characters`,
    );
  }
  if (!isSafeHttpUrl(trimmed)) {
    throw new BadRequestException(
      `${fieldLabel} must be a valid http:// or https:// URL`,
    );
  }
  return trimmed;
}

/**
 * Validates logo/media references that may be either an http(s) URL or a relative S3/upload key,
 * while strictly blocking active/dangerous schemes such as javascript:, data:, vbscript:, file:, or //.
 */
export function assertSafeMediaOrHttpUrl(
  raw: unknown,
  fieldLabel = 'Media URL',
  maxLength = 2048,
): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldLabel} must be a string`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    trimmed.length > maxLength ||
    hasControlChars(trimmed) ||
    trimmed.startsWith('//')
  ) {
    throw new BadRequestException(`Invalid ${fieldLabel}`);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    if (!isSafeHttpUrl(trimmed)) {
      throw new BadRequestException(
        `${fieldLabel} must use http:// or https://`,
      );
    }
    return trimmed;
  }
  if (trimmed.includes('..')) {
    throw new BadRequestException(`Invalid ${fieldLabel}`);
  }
  return trimmed;
}
