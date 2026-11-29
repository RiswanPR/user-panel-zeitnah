import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isSafePreviewIframeUrl, isTrustedVdoCipherOrigin } from './courseUi.js';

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

  it('isTrustedVdoCipherOrigin strictly validates HTTPS protocol and exact host/subdomain', () => {
    assert.equal(isTrustedVdoCipherOrigin('https://player.vdocipher.com'), true);
    assert.equal(isTrustedVdoCipherOrigin('https://vdocipher.com'), true);
    assert.equal(isTrustedVdoCipherOrigin('https://vdocipher.com.evil.com'), false);
    assert.equal(isTrustedVdoCipherOrigin('https://evil-vdocipher.com'), false);
    assert.equal(isTrustedVdoCipherOrigin('http://player.vdocipher.com'), false);
    assert.equal(isTrustedVdoCipherOrigin('null'), false);
  });

  it('isSafePreviewIframeUrl and ResourcePreviewModal block SVG inline previews and untrusted external iframes', () => {
    assert.equal(
      isSafePreviewIframeUrl('https://zeitnahacademy.com/api/uploads/lesson.pdf'),
      true,
    );
    assert.equal(
      isSafePreviewIframeUrl('https://zeitnah-prod.s3.ap-south-1.amazonaws.com/docs/guide.pdf'),
      true,
    );
    assert.equal(isSafePreviewIframeUrl('https://evil.example/phish.pdf'), false);
    assert.equal(
      isSafePreviewIframeUrl('https://zeitnahacademy.com/uploads/vector.svg'),
      false,
    );
    assert.equal(
      isSafePreviewIframeUrl('https://zeitnahacademy.com/uploads/page.html'),
      false,
    );

    const modalSrc = fs.readFileSync(
      path.resolve('src/components/classroom/ResourcePreviewModal.jsx'),
      'utf8',
    );
    assert.match(modalSrc, /isSvgFile/);
    assert.match(modalSrc, /canEmbedPdfIframe/);
    assert.match(modalSrc, /rel="noopener noreferrer"/);

    const classViewSrc = fs.readFileSync(
      path.resolve('src/pages/courses/ClassView.jsx'),
      'utf8',
    );
    assert.match(classViewSrc, /isTrustedVdoCipherOrigin\(event\?\.origin\)/);
  });
});
