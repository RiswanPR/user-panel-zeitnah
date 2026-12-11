import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronRight,
  AlertTriangle,
  HelpCircle,
  Menu,
} from 'lucide-react';

export default function LearningHeader({
  playbackState = null,
  course,
  chapter,
  currentClass,
  learningProgress,
  syncState,
  isClassCompleted,
  onOpenCurriculum,
  onOpenIssueModal,
  onOpenShortcuts,
}) {
  const navigate = useNavigate();

  const courseCompletionPercent = Math.min(
    100,
    Math.max(0, Math.round(learningProgress?.completionPercent || 0))
  );

  const syncLabel = playbackState === "FAILED"
    ? "Playback unavailable"
    : playbackState === "RETRYING"
    ? "Reconnecting..."
    : isClassCompleted
    ? 'Completed'
    : syncState === 'saved'
    ? 'Progress saved'
    : syncState === 'saving'
    ? 'Saving...'
    : syncState === 'watching'
    ? ((!playbackState || playbackState === 'PLAYING') ? 'Playing' : 'Connecting to player')
    : syncState === 'error'
    ? 'Sync Failed'
    : 'Ready';

  const syncDotColor = playbackState === "FAILED"
    ? 'bg-rose-500'
    : playbackState === "RETRYING"
    ? 'bg-amber-400 animate-pulse'
    : isClassCompleted || syncState === 'saved'
    ? 'bg-emerald-400'
    : syncState === 'saving' || syncState === 'watching'
    ? 'bg-brand-mint animate-pulse'
    : syncState === 'error'
    ? 'bg-rose-500'
    : 'bg-text-muted';

  return (
    <header className="sticky top-0 z-30 w-full bg-bg-base/95 backdrop-blur-xl border-b border-border transition-all">
      <div className="max-w-[1680px] mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4">
        {/* Left: Brand / Back Navigation and Breadcrumb Trail */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => {
              try {
                window.ReactNativeWebView?.postMessage?.(
                  JSON.stringify({ type: 'CLOSE_VDOCIPHER_NATIVE' })
                );
              } catch {
                // Ignore
              }
              if (course?._id) {
                navigate(`/courses/${course._id}/chapters`);
              } else {
                navigate('/courses');
              }
            }}
            aria-label="Back to course overview"
            className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl border border-border bg-surface-elevated/60 hover:bg-surface-elevated text-text-muted hover:text-text-primary flex items-center justify-center transition-all cursor-pointer shrink-0 focus-ring"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          {/* Breadcrumbs with strict viewport safety */}
          <nav aria-label="Course hierarchy" className="flex items-center gap-1.5 min-w-0 text-xs text-text-muted">
            <Link
              to="/courses"
              className="hidden md:inline hover:text-text-primary transition-colors truncate shrink-0"
            >
              Courses
            </Link>

            {course?.name && (
              <>
                <ChevronRight className="hidden md:inline w-3 h-3 text-text-faint shrink-0" />
                <Link
                  to={`/courses/${course._id}/chapters`}
                  title={course.name}
                  className="hidden sm:inline font-medium hover:text-text-primary transition-colors truncate max-w-[100px] md:max-w-[180px] lg:max-w-[240px]"
                >
                  {course.name}
                </Link>
              </>
            )}

            {chapter?.title && (
              <>
                <ChevronRight className="hidden sm:inline w-3 h-3 text-text-faint shrink-0" />
                <span
                  title={chapter.title}
                  className="hidden lg:inline text-text-muted truncate max-w-[140px]"
                >
                  {chapter.title}
                </span>
              </>
            )}

            <ChevronRight className="w-3 h-3 text-text-faint shrink-0 sm:hidden" />
            <span
              title={currentClass?.title || 'Lesson'}
              className="text-text-primary font-semibold truncate text-xs sm:text-sm max-w-[120px] xs:max-w-[160px] sm:max-w-[240px] md:max-w-[320px]"
            >
              {currentClass?.title || 'Lesson'}
            </span>
          </nav>
        </div>

        {/* Right: Sync Status, Progress, and Action Controls */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {/* Micro-Sync Status Badge */}
          <div
            title={`Playback Status: ${syncLabel}`}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border bg-surface-elevated/60 text-[11px] font-medium text-text-secondary"
          >
            <span className={`w-2 h-2 rounded-full ${syncDotColor}`} />
            <span className="hidden sm:inline">{syncLabel}</span>
          </div>

          {/* Overall Course Progress Chip (Desktop & Tablet) */}
          <div
            className="hidden md:flex items-center gap-2.5 px-3 py-1 rounded-xl border border-border bg-surface-elevated/60"
            title={`Course Progress: ${courseCompletionPercent}%`}
          >
            <div className="w-14 lg:w-16 h-1.5 rounded-full bg-border/60 overflow-hidden">
              <div
                className="h-full rounded-full bg-brand-mint transition-all duration-500"
                style={{ width: `${courseCompletionPercent}%` }}
              />
            </div>
            <span className="text-[11px] font-mono font-bold text-brand-mint">
              {courseCompletionPercent}%
            </span>
          </div>

          {/* Keyboard Shortcuts Trigger (Hidden on small mobile) */}
          <button
            type="button"
            onClick={onOpenShortcuts}
            aria-label="View keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            className="hidden sm:flex h-9 w-9 rounded-xl border border-border bg-surface-elevated/60 hover:bg-surface-elevated text-text-muted hover:text-text-primary items-center justify-center transition-all cursor-pointer focus-ring"
          >
            <HelpCircle className="w-4 h-4" />
          </button>

          {/* Report Video Issue Trigger (Hidden on mobile) */}
          <button
            type="button"
            onClick={onOpenIssueModal}
            aria-label="Report a playback problem"
            title="Report playback problem"
            className="hidden lg:flex items-center gap-1.5 h-9 px-3 rounded-xl border border-border bg-surface-elevated/60 hover:bg-surface-elevated text-[11px] font-semibold text-text-secondary hover:text-text-primary transition-all cursor-pointer focus-ring"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-warning" />
            <span>Report Issue</span>
          </button>

          {/* Curriculum Drawer Toggle (Mobile & Tablet < 1280px) */}
          <button
            type="button"
            onClick={onOpenCurriculum}
            aria-label="Toggle course curriculum drawer"
            className="xl:hidden h-9 px-3 sm:px-3.5 rounded-xl border border-brand-mint/30 bg-brand-mint/10 hover:bg-brand-mint/20 text-brand-mint text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 sm:gap-2 transition-all cursor-pointer focus-ring shrink-0"
          >
            <Menu className="w-4 h-4" />
            <span className="hidden xs:inline">Curriculum</span>
          </button>
        </div>
      </div>
    </header>
  );
}
