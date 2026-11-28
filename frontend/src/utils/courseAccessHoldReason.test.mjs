import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCourseAccessHoldInfo, sanitizeAccessText } from './courseUi.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

describe('Course Access Hold & Expiration Reason UI Resolution', () => {
  it('sanitizeAccessText strips HTML tags and control characters cleanly', () => {
    assert.equal(
      sanitizeAccessText('<script>xss()</script><b>Installment #2</b>\noverdue'),
      'xss() Installment #2 overdue',
    );
    assert.equal(sanitizeAccessText(null), '');
  });

  it('getCourseAccessHoldInfo surfaces exact Finance Panel hold reason and deadline', () => {
    const info = getCourseAccessHoldInfo({
      feeBlocked: true,
      accessStatus: 'denied_fee',
      accessReason: 'Installment #3 pending verification',
      feeDeadline: '2026-12-10T00:00:00.000Z',
    });

    assert.equal(info.isOnHold, true);
    assert.equal(info.isExpired, false);
    assert.equal(info.title, 'Course Access On Hold');
    assert.equal(info.statusBadge, 'Fee / Access Hold');
    assert.equal(info.reason, 'Installment #3 pending verification');
    assert.equal(info.dateNote, 'Fee deadline: 10 Dec 2026');
  });

  it('getCourseAccessHoldInfo distinguishes denied_expired / past End_Date from manual fee holds', () => {
    const expiredWithCustom = getCourseAccessHoldInfo({
      feeBlocked: true,
      accessStatus: 'denied_expired',
      accessReason: 'Course validity period ended per enrollment schedule',
      enrollmentEndDate: '2026-10-01T00:00:00.000Z',
    });

    assert.equal(expiredWithCustom.isOnHold, true);
    assert.equal(expiredWithCustom.isExpired, true);
    assert.equal(expiredWithCustom.statusBadge, 'Access Expired');
    assert.equal(
      expiredWithCustom.reason,
      'Course validity period ended per enrollment schedule',
    );
    assert.equal(expiredWithCustom.dateNote, 'Enrollment ended: 01 Oct 2026');

    const expiredFallback = getCourseAccessHoldInfo({
      feeBlocked: true,
      accessStatus: 'denied_expired',
      accessReason: '',
      enrollmentEndDate: '2026-10-01T00:00:00.000Z',
    });
    assert.match(expiredFallback.reason, /expired on 01 Oct 2026/);
  });

  it('CourseChapters, CourseClasses, ClassView, and Course cards render CourseHoldNotice / getCourseAccessHoldInfo', () => {
    const chapters = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/courses/CourseChapters.jsx'),
      'utf8',
    );
    const classesPage = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/courses/CourseClasses.jsx'),
      'utf8',
    );
    const classView = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/courses/ClassView.jsx'),
      'utf8',
    );
    const holdNotice = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/CourseHoldNotice.jsx'),
      'utf8',
    );
    const card = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/CourseCard.jsx'),
      'utf8',
    );

    assert.match(chapters, /CourseHoldNotice/);
    assert.match(chapters, /getCourseAccessHoldInfo/);
    assert.match(classesPage, /CourseHoldNotice/);
    assert.match(classesPage, /getCourseAccessHoldInfo/);
    assert.match(classView, /getCourseAccessHoldInfo/);
    assert.match(holdNotice, /Course Access On Hold|hold\.title/);
    assert.match(card, /CourseHoldNotice/);
  });
});
