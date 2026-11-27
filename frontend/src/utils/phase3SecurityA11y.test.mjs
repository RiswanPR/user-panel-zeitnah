import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isCoursePurchased, normalizeCurriculum } from './courseCurriculum.js';
import { getUploadUrl } from './courseUi.js';
import { resolveNotificationRoute } from './notificationUtils.js';

describe('Phase 3: Enrollment Consistency, URL Redirect Safety, Layout & A11y Tests', () => {
  it('getUploadUrl rejects javascript:, data:, vbscript: schemes and protocol-relative // URLs', () => {
    assert.equal(getUploadUrl('javascript:alert(1)'), null);
    assert.equal(getUploadUrl('JAVASCRIPT:alert(1)'), null);
    assert.equal(getUploadUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(getUploadUrl('vbscript:msgbox(1)'), null);
    assert.equal(getUploadUrl('//evil.example/payload.png'), null);
    assert.match(getUploadUrl('courses/thumb.png'), /\/uploads\/courses\/thumb\.png$/);
  });

  it('resolveNotificationRoute rejects // protocol-relative URLs and unsafe URI schemes', () => {
    const protoRelative = resolveNotificationRoute({ actionUrl: '//evil.example/phish' });
    assert.equal(protoRelative.isNavigable, false);
    assert.equal(protoRelative.url, '/notifications');

    const jsUri = resolveNotificationRoute({ actionUrl: 'javascript:alert(1)' });
    assert.equal(jsUri.isNavigable, false);
    assert.equal(jsUri.url, '/notifications');

    const safeInternal = resolveNotificationRoute({ actionUrl: '/courses/123/chapters' });
    assert.equal(safeInternal.isNavigable, true);
    assert.equal(safeInternal.url, '/courses/123/chapters');
  });

  it('isCoursePurchased & normalizeCurriculum never infer enrollment from learningProgress alone or when feeBlocked is true', () => {
    assert.equal(
      isCoursePurchased({ learningProgress: { completionPercent: 60 }, purchased: false }),
      false
    );
    assert.equal(
      isCoursePurchased({ purchased: true, feeBlocked: true }),
      false
    );
    assert.equal(isCoursePurchased({ purchased: true, feeBlocked: false }), true);

    const curriculum = normalizeCurriculum({
      course: {
        _id: 'c-1',
        type: 'Online',
        purchased: false,
        learningProgress: { completionPercent: 50 },
      },
      rawChapters: [
        { _id: 'ch-1', uniqueCode: 'CH1', title: 'Ch 1', classes: [{ _id: 'cls-1', title: 'L1', locked: true }] },
      ],
      purchased: false,
    });
    assert.equal(curriculum.course.isEnrolled, false);
  });

  it('verifies MainLayout isolates classroom player routes and removes mobile bottom nav / double header', () => {
    const layout = fs.readFileSync(path.resolve('src/layouts/MainLayout.jsx'), 'utf8');
    assert.match(layout, /isClassroomActive\s*=[\s\S]*\/courses\/class\//);
    assert.match(layout, /\{!isClassroomActive\s*&&\s*\([\s\S]*<MainNavbar/);
    assert.match(layout, /!isMessagesActiveConversation\s*&&\s*!isReelsActive\s*&&\s*!isClassroomActive/);
  });

  it('verifies ClassView, CourseChapters, CourseClasses, VerifyLoginOtp, ProtectedRoute, NotificationsPage hardening & a11y', () => {
    const classView = fs.readFileSync(path.resolve('src/pages/courses/ClassView.jsx'), 'utf8');
    assert.match(classView, /"https:\/\/player\.vdocipher\.com"/);
    assert.doesNotMatch(classView, /postMessage\([\s\S]*?,\s*"\*"\s*\)/);
    assert.match(classView, /role="dialog"/);
    assert.match(classView, /aria-modal="true"/);
    assert.match(classView, /isAccessDenied/);

    const verifyOtp = fs.readFileSync(path.resolve('src/pages/auth/VerifyLoginOtp.jsx'), 'utf8');
    assert.match(verifyOtp, /!path\.startsWith\("\/\/"\)/);

    const protectedRoute = fs.readFileSync(
      path.resolve('src/components/common/ProtectedRoute/ProtectedRoute.jsx'),
      'utf8'
    );
    assert.doesNotMatch(protectedRoute, /text-white/);
    assert.match(protectedRoute, /text-text-primary/);

    const notifications = fs.readFileSync(
      path.resolve('src/pages/notifications/NotificationsPage.jsx'),
      'utf8'
    );
    assert.match(notifications, /aria-label="Clear search"/);

    const chapters = fs.readFileSync(path.resolve('src/pages/courses/CourseChapters.jsx'), 'utf8');
    assert.doesNotMatch(chapters, /bg-brand-yellow text-bg-base/);
    assert.match(chapters, /bg-brand-yellow text-brand-navy/);

    const classes = fs.readFileSync(path.resolve('src/pages/courses/CourseClasses.jsx'), 'utf8');
    assert.doesNotMatch(classes, /bg-brand-yellow text-bg-base/);
    assert.match(classes, /bg-brand-yellow text-brand-navy/);
  });
});
