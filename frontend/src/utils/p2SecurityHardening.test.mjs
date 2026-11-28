import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('P2 Frontend Client Security Hardening', () => {
  it('vite.config.js disables public production sourcemaps by default', () => {
    const viteConfig = fs.readFileSync(path.resolve('vite.config.js'), 'utf8');
    assert.doesNotMatch(viteConfig, /\bsourcemap:\s*true\b/);
    assert.match(viteConfig, /process\.env\.VITE_SOURCEMAPS === 'true' \? 'hidden' : false/);
  });

  it('VideoStage.jsx opens external fallback tabs with noopener,noreferrer', () => {
    const videoStage = fs.readFileSync(
      path.resolve('src/components/classroom/VideoStage.jsx'),
      'utf8',
    );
    assert.match(videoStage, /window\.open\(cleanUrl,\s*'_blank',\s*'noopener,noreferrer'\)/);
  });

  it('deeplinks.ts validates deep-link hosts and rejects untrusted or protocol-relative targets', () => {
    const deeplinks = fs.readFileSync(path.resolve('src/native/deeplinks.ts'), 'utf8');
    assert.match(deeplinks, /ALLOWED_DEEPLINK_HOSTS/);
    assert.match(deeplinks, /isAllowedDeepLinkHost/);
    assert.match(deeplinks, /normalized\.startsWith\('\/\/'\)/);
    assert.match(deeplinks, /url\.protocol === 'zeitnah:'/);
  });
});
