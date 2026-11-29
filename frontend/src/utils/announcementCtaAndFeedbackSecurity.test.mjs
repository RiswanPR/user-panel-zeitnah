import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSafeCtaLink } from './courseUi.js';

describe('Announcement CTA URL Hardening & ErrorFeedbackModal Credentials', () => {
  it('permits single-slash internal paths and valid http(s) URLs in resolveSafeCtaLink', () => {
    assert.deepEqual(resolveSafeCtaLink('/courses/123?tab=notes#top'), {
      href: '/courses/123?tab=notes#top',
      isExternal: false,
    });
    assert.deepEqual(resolveSafeCtaLink('  HTTPS://zeitnahacademy.com/docs  '), {
      href: 'https://zeitnahacademy.com/docs',
      isExternal: true,
    });
    assert.deepEqual(resolveSafeCtaLink({ url: 'http://localhost:3000/guide' }), {
      href: 'http://localhost:3000/guide',
      isExternal: true,
    });
  });

  it('rejects javascript:, data:, vbscript:, protocol-relative //, backslash, control chars, and scheme-less relative strings', () => {
    for (const unsafe of [
      'javascript:alert(1)',
      'JavaScript:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.example/phish',
      '/\\evil.example',
      '\u0007/courses/1',
      'courses/123',
      '',
      null,
    ]) {
      assert.deepEqual(resolveSafeCtaLink(unsafe), {
        href: null,
        isExternal: false,
      });
    }
  });

  it('verifies PlatformAnnouncementBanner uses resolveSafeCtaLink and safe external link attributes', () => {
    const bannerSrc = fs.readFileSync(
      path.resolve('src/components/announcements/PlatformAnnouncementBanner.jsx'),
      'utf8',
    );
    assert.match(bannerSrc, /resolveSafeCtaLink/);
    assert.match(bannerSrc, /rel="noopener noreferrer"/);
    assert.match(bannerSrc, /target="_blank"/);
  });

  it('verifies ErrorFeedbackModal includes cookie credentials on /error-reports POST', () => {
    const modalSrc = fs.readFileSync(
      path.resolve('src/components/ErrorFeedbackModal.jsx'),
      'utf8',
    );
    assert.match(modalSrc, /fetch\(`\$\{baseURL\}\/error-reports`/);
    assert.match(modalSrc, /credentials:\s*["']include["']/);
  });
});
