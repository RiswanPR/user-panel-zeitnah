import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCurriculum } from './courseCurriculum.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

describe('P1 UI, Overlay, Media Fallback & Metadata Consistency', () => {
  it('CookieConsentBanner defers during onboarding and clears mobile bottom nav', () => {
    const cookieBanner = fs.readFileSync(
      path.join(SRC_ROOT, 'components/common/CookieConsentBanner.jsx'),
      'utf8',
    );
    const onboardingCtx = fs.readFileSync(
      path.join(SRC_ROOT, 'context/OnboardingContext.jsx'),
      'utf8',
    );

    assert.match(onboardingCtx, /export function useOptionalOnboarding/);
    assert.match(cookieBanner, /useOptionalOnboarding/);
    assert.match(cookieBanner, /if \(isOnboardingOpen \|\| \(!isVisible && !showPreferencesModal\)\) return null/);
    assert.match(cookieBanner, /bottom-\[calc\(4\.75rem\+env\(safe-area-inset-bottom,0px\)\)\]\s+md:bottom-4/);
  });

  it('Profile page & section headers prevent 390px mobile horizontal overflow', () => {
    const profilePage = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/profile/Profile.jsx'),
      'utf8',
    );
    const recommendations = fs.readFileSync(
      path.join(SRC_ROOT, 'components/profile/ProfileRecommendationsSection.jsx'),
      'utf8',
    );
    const lessonTabs = fs.readFileSync(
      path.join(SRC_ROOT, 'components/classroom/LessonTabs.jsx'),
      'utf8',
    );
    const courseNavbar = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/CourseNavbar.jsx'),
      'utf8',
    );

    assert.match(profilePage, /w-full min-w-0 overflow-x-clip/);
    assert.match(profilePage, /lg:col-span-4 space-y-6 sm:space-y-8 min-w-0/);
    assert.match(
      recommendations,
      /flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6/,
    );
    assert.match(lessonTabs, /px-2\.5 sm:px-4 py-2\.5 sm:py-3/);
    assert.match(courseNavbar, /placeholder="Search courses\.\.\."/);
  });

  it('OptimizedImage & course/chapter covers eliminate NO IMAGE bleed and raw unguarded cover imgs', () => {
    const optimizedImage = fs.readFileSync(
      path.join(SRC_ROOT, 'components/ui/OptimizedImage.jsx'),
      'utf8',
    );
    const chapterCard = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/ChapterCard.jsx'),
      'utf8',
    );
    const courseChapters = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/courses/CourseChapters.jsx'),
      'utf8',
    );

    assert.match(optimizedImage, /if \(fallback === null\)\s*\{\s*return null;\s*\}/);
    assert.match(chapterCard, /fallback=\{null\}/);
    assert.match(courseChapters, /CourseCoverFallback/);
    assert.match(courseChapters, /<OptimizedImage/);
    assert.doesNotMatch(courseChapters, /placehold\.co/);
  });

  it('CourseChapters renders Recorded Course case-insensitively and normalizeCurriculum trusts loaded chapters count', () => {
    const courseChapters = fs.readFileSync(
      path.join(SRC_ROOT, 'pages/courses/CourseChapters.jsx'),
      'utf8',
    );
    assert.match(
      courseChapters,
      /String\(course\.type \|\| ""\)\.trim\(\)\.toLowerCase\(\) === "recording"\s*\?\s*"Recorded Course"\s*:\s*"Online Course"/,
    );

    const normalized = normalizeCurriculum({
      course: {
        _id: 'c1',
        name: 'Survey Masterclass',
        type: 'Recording',
        purchased: true,
        learningProgress: {
          totalClasses: 87,
          completedClasses: 1,
          completionPercent: 1,
        },
      },
      rawChapters: [
        {
          _id: 'ch1',
          uniqueCode: 'CH1',
          classes: Array.from({ length: 40 }, (_, i) => ({ _id: `a-${i}` })),
        },
        {
          _id: 'ch2',
          uniqueCode: 'CH2',
          classes: Array.from({ length: 46 }, (_, i) => ({ _id: `b-${i}` })),
        },
      ],
      purchased: true,
    });

    assert.equal(normalized.overallProgress.totalClasses, 86);
  });
});
