import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('P0 Web Token Storage, CSP & Cookie/Nginx Hardening', () => {
  it('storage.ts keeps access and refresh tokens out of window.localStorage on web', () => {
    const content = fs.readFileSync(path.resolve('src/services/storage.ts'), 'utf8');

    assert.match(content, /isMemoryOnlyAuthKey/);
    assert.match(content, /window\.localStorage\.removeItem\(STORAGE_KEYS\.TOKEN\)/);
    assert.match(content, /window\.localStorage\.removeItem\(STORAGE_KEYS\.REFRESH_TOKEN\)/);
    assert.match(
      content,
      /public getAccessToken\(\): string \| null \{\s*if \(!this\.isNative\) \{\s*return memoryCache\.get\(STORAGE_KEYS\.TOKEN\) \|\| null;/
    );
    assert.match(
      content,
      /public setAccessToken\(token: string\): void \{\s*if \(!this\.isNative\) \{\s*memoryCache\.set\(STORAGE_KEYS\.TOKEN, token\);/
    );
  });

  it('AuthContext.tsx & api.ts hydrate web sessions via valid session marker + refresh-token cookie', () => {
    const authCtx = fs.readFileSync(path.resolve('src/context/AuthContext.tsx'), 'utf8');
    const apiCode = fs.readFileSync(path.resolve('src/services/api.ts'), 'utf8');

    assert.match(authCtx, /hasValidSessionMarker/);
    assert.match(authCtx, /getRefreshedToken/);
    assert.match(apiCode, /hasValidWebSession/);
    assert.match(apiCode, /X-Requested-With/);
  });

  it('backend main.ts & docs/nginx-zeitnahacademy.conf define Strict-Transport-Security, X-Forwarded-Proto, and VdoCipher/S3 CSP', () => {
    const backendMain = fs.readFileSync(path.resolve('../backend/src/main.ts'), 'utf8');
    const nginxConf = fs.readFileSync(path.resolve('../docs/nginx-zeitnahacademy.conf'), 'utf8');

    assert.match(backendMain, /frameAncestors:\s*\["'self'"\]/);
    assert.match(backendMain, /https:\/\/player\.vdocipher\.com/);
    assert.match(backendMain, /https:\/\/\*\.amazonaws\.com/);

    assert.match(nginxConf, /server_tokens off;/);
    assert.match(nginxConf, /proxy_set_header X-Forwarded-Proto \$scheme;/);
    assert.match(nginxConf, /Strict-Transport-Security/);
    assert.match(nginxConf, /X-Frame-Options "SAMEORIGIN"/);
    assert.match(nginxConf, /X-Content-Type-Options "nosniff"/);
    assert.match(nginxConf, /player\.vdocipher\.com/);
  });
});
