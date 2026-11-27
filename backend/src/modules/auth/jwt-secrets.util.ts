import * as crypto from 'crypto';

export type JwtSecrets = {
  accessSecret: string;
  refreshSecret: string;
};

/**
 * Resolves and validates distinct signing secrets for access and refresh JWTs.
 * Fails fast in production if either secret is missing, and in all environments
 * if JWT_REFRESH_SECRET equals JWT_SECRET.
 */
export function resolveJwtSecrets(): JwtSecrets {
  const isProduction = process.env.NODE_ENV === 'production';
  const rawAccessSecret = (process.env.JWT_SECRET || '').trim();
  const rawRefreshSecret = (process.env.JWT_REFRESH_SECRET || '').trim();

  if (
    rawAccessSecret &&
    rawRefreshSecret &&
    rawAccessSecret === rawRefreshSecret
  ) {
    throw new Error('JWT_REFRESH_SECRET must be distinct from JWT_SECRET');
  }

  if (isProduction) {
    if (!rawAccessSecret) {
      throw new Error('JWT_SECRET must be configured in production');
    }
    if (!rawRefreshSecret) {
      throw new Error(
        'JWT_REFRESH_SECRET must be configured in production and distinct from JWT_SECRET',
      );
    }
    return {
      accessSecret: rawAccessSecret,
      refreshSecret: rawRefreshSecret,
    };
  }

  const accessSecret = rawAccessSecret || 'dev-only-insecure-access-secret';
  const refreshSecret =
    rawRefreshSecret ||
    crypto
      .createHmac('sha256', accessSecret)
      .update('zeitnah-nonprod-refresh-secret')
      .digest('hex');

  if (accessSecret === refreshSecret) {
    throw new Error('JWT_REFRESH_SECRET must be distinct from JWT_SECRET');
  }

  return {
    accessSecret,
    refreshSecret,
  };
}
