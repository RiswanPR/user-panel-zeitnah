import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

describe('P2 Player Layering, Contrast, Spacing & Query Caching Polish', () => {
  it('VideoStage renders Protected Stream Notice inside an opaque card over opaque backdrop', () => {
    const videoStage = fs.readFileSync(
      path.join(SRC_ROOT, 'components/classroom/VideoStage.jsx'),
      'utf8',
    );
    assert.doesNotMatch(videoStage, /bg-black\/90/);
    assert.match(videoStage, /absolute inset-0 z-40 bg-black flex items-center justify-center/);
    assert.match(videoStage, /rounded-2xl border border-border bg-surface-card/);
  });

  it('Light/Dark contrast & spacing improvements applied across cards, avatar, navbar, hero KPI, and mobile nav', () => {
    const featuredCard = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/FeaturedRecordingCard.jsx'),
      'utf8',
    );
    const profileAvatar = fs.readFileSync(
      path.join(SRC_ROOT, 'components/profile/ProfileAvatar.jsx'),
      'utf8',
    );
    const mainNavbar = fs.readFileSync(
      path.join(SRC_ROOT, 'components/navigation/MainNavbar.jsx'),
      'utf8',
    );
    const courseHero = fs.readFileSync(
      path.join(SRC_ROOT, 'components/courses/CourseHero.jsx'),
      'utf8',
    );
    const mainLayout = fs.readFileSync(
      path.join(SRC_ROOT, 'layouts/MainLayout.jsx'),
      'utf8',
    );

    assert.match(
      featuredCard,
      /text-brand-navy dark:text-text-primary[\s\S]*group-hover:text-brand-primary dark:group-hover:text-brand-mint/,
    );
    assert.match(profileAvatar, /bg-brand-navy dark:bg-surface-elevated/);
    assert.match(mainNavbar, /max-w-\[135px\] 2xl:max-w-\[180px\]/);
    assert.match(courseHero, /lg:min-w-\[360px\]/);
    assert.match(courseHero, /flex items-center justify-between gap-2 mb-2\.5/);
    assert.doesNotMatch(
      mainLayout,
      /aria-label="Mobile Bottom Navigation"[\s\S]*?text-text-faint/,
    );
  });

  it('Global React Query defaults and layout/auth/context queries configure staleTime and disable mount/focus bursts', () => {
    const queryClientFile = fs.readFileSync(
      path.join(SRC_ROOT, 'services/queryClient.ts'),
      'utf8',
    );
    const authCtx = fs.readFileSync(
      path.join(SRC_ROOT, 'context/AuthContext.tsx'),
      'utf8',
    );
    const notifCtx = fs.readFileSync(
      path.join(SRC_ROOT, 'context/NotificationContext.jsx'),
      'utf8',
    );
    const msgCtx = fs.readFileSync(
      path.join(SRC_ROOT, 'context/MessagingContext.jsx'),
      'utf8',
    );
    const announcementsHook = fs.readFileSync(
      path.join(SRC_ROOT, 'hooks/usePlatformAnnouncements.js'),
      'utf8',
    );
    const bizHook = fs.readFileSync(
      path.join(SRC_ROOT, 'hooks/useBusinessProfile.js'),
      'utf8',
    );
    const leaderboardCard = fs.readFileSync(
      path.join(SRC_ROOT, 'components/sidebar/LeaderboardSidebarCard.jsx'),
      'utf8',
    );

    assert.match(queryClientFile, /refetchOnWindowFocus:\s*false/);
    assert.match(queryClientFile, /refetchOnMount:\s*false/);
    assert.match(authCtx, /queryClient\.fetchQuery[\s\S]*?\["auth",\s*"me"\]/);
    assert.match(authCtx, /PROFILE_QUERY_KEYS\.ME/);
    assert.match(notifCtx, /refetchOnMount:\s*false/);
    assert.match(msgCtx, /refetchOnMount:\s*false/);
    assert.match(announcementsHook, /refetchOnMount:\s*false/);
    assert.match(bizHook, /refetchOnMount:\s*false/);
    assert.match(leaderboardCard, /refetchOnMount:\s*false/);
  });
});
