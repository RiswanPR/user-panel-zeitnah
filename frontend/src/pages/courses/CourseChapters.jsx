import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  BookOpen,
  Lock,
  Play,
  HelpCircle,
  ChevronRight,
} from "lucide-react";
import ChapterCard from "../../components/courses/ChapterCard";
import CourseTypeBadge from "../../components/courses/CourseTypeBadge";
import CourseEnquiryModal from "../../components/courses/CourseEnquiryModal";
import CourseCoverFallback from "../../components/courses/CourseCoverFallback";
import CourseHoldNotice from "../../components/courses/CourseHoldNotice";
import OptimizedImage from "../../components/ui/OptimizedImage";
import api from "../../services/api";
import { useImagePreloader } from "../../hooks/useImagePreloader";
import { normalizeCurriculum } from "../../utils/courseCurriculum";
import { getUploadUrl, getCourseAccessHoldInfo, buildCourseViewError } from "../../utils/courseUi";

function CourseChapters() {
  const { courseId } = useParams();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [enquiryModalOpen, setEnquiryModalOpen] = useState(false);

  const [errorState, setErrorState] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let mounted = true;
    const loadChapters = async () => {
      try {
        setLoading(true);
        setErrorState(null);
        setData(null);
        const res = await api.get(`/courses/${courseId}/chapters`);
        if (mounted) setData(res.data);
      } catch (error) {
        console.error("Failed to load chapters:", error);
        if (mounted) {
          const parsed = buildCourseViewError(error, {
            fallbackMessage: "Unable to load course syllabus right now.",
            notFoundMessage: "This course syllabus could not be found.",
            forbiddenMessage: "Course enrollment or fee settlement is required to view this syllabus.",
          });
          if (!parsed.isCancelled) {
            setErrorState(parsed);
          }
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };
    loadChapters();
    return () => {
      mounted = false;
    };
  }, [courseId, reloadNonce]);

  // Unified authoritative curriculum model
  const curriculum = useMemo(() => {
    if (!data) return null;
    return normalizeCurriculum({
      course: data.course,
      rawChapters: data.chapters || [],
      purchased: data.purchased,
    });
  }, [data]);

  const totalClasses = useMemo(() => {
    if (curriculum?.overallProgress?.totalClasses) {
      return curriculum.overallProgress.totalClasses;
    }
    return data?.chapters?.reduce((sum, ch) => sum + (ch.totalClasses || 0), 0) || 0;
  }, [curriculum, data]);

  // Preload chapter cover images in background
  const chapterImageUrls = useMemo(
    () => (data?.chapters || []).map((ch) => ch.coverImage).filter(Boolean),
    [data]
  );
  useImagePreloader(chapterImageUrls);

  if (loading) {
    return (
      <div className="space-y-8 max-w-7xl mx-auto">
        <div className="h-4 w-48 shimmer rounded" />
        <div className="rounded-2xl border border-border bg-surface-card p-6 sm:p-8 flex flex-col md:flex-row gap-6">
          <div
            className="w-full md:w-5/12 aspect-video shimmer rounded-xl shrink-0"
            style={{ aspectRatio: "16 / 9" }}
          />
          <div className="flex-1 space-y-4">
            <div className="h-4 w-32 shimmer rounded" />
            <div className="h-8 w-3/4 shimmer rounded-lg" />
            <div className="h-4 w-full shimmer rounded" />
            <div className="h-10 w-44 shimmer rounded-xl mt-4" />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-56 shimmer rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!data || !data.course) {
    const isForbidden = errorState?.isAccessDenied || errorState?.status === 403;
    const isNotFound = errorState?.isNotFound || errorState?.status === 404;
    const isAuthError = Boolean(errorState?.isAuthError || errorState?.status === 401);
    const errorHoldInfo =
      isForbidden && (errorState?.feeBlocked || errorState?.isExpired)
        ? getCourseAccessHoldInfo(errorState)
        : null;
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center text-center max-w-lg mx-auto space-y-4">
        {errorHoldInfo ? (
          <div className="w-full text-left">
            <CourseHoldNotice source={errorState} variant="banner" />
          </div>
        ) : (
          <>
            <div className="w-12 h-12 rounded-2xl bg-surface-elevated border border-border flex items-center justify-center text-warning">
              <Lock className="w-5 h-5" />
            </div>
            <h2 className="font-heading font-bold text-lg text-text-primary">
              {isAuthError
                ? "Session Expired"
                : isForbidden
                  ? "Enrollment Required"
                  : isNotFound
                    ? "Course Not Found"
                    : errorState?.isRateLimited
                      ? "Too Many Requests"
                      : "Unable to Load Syllabus"}
            </h2>
            <p className="text-text-muted text-sm font-medium break-words">
              {errorState?.message || "Unable to load course syllabus right now."}
            </p>
          </>
        )}
        <div className="flex items-center gap-3">
          {isAuthError ? (
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-mint text-bg-base text-xs font-bold uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer min-h-[44px]"
            >
              Sign In
            </button>
          ) : (
            !isForbidden &&
            !isNotFound && (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-mint text-bg-base text-xs font-bold uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer min-h-[44px]"
              >
                Try Again
              </button>
            )
          )}
          <button
            type="button"
            onClick={() => navigate("/courses")}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-surface-elevated border border-border text-xs font-semibold text-text-primary hover:bg-surface-elevated/80 transition-all cursor-pointer min-h-[44px]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Courses
          </button>
        </div>
      </div>
    );
  }

  const {
    course,
    chapters = [],
    purchased,
    feeBlocked,
    accessReason,
    accessStatus,
    feeDeadline,
    enrollmentEndDate,
    isExpired,
  } = data;
  const holdInfo = getCourseAccessHoldInfo(
    { feeBlocked, accessReason, accessStatus, feeDeadline, enrollmentEndDate, isExpired },
    course,
  );
  const isFeeBlocked = Boolean(feeBlocked || course?.feeBlocked || holdInfo.isOnHold);
  const isPurchased =
    !isFeeBlocked &&
    (Boolean(purchased) ||
      course?.purchased === true ||
      course?.isPurchased === true ||
      course?.isEnrolled === true);
  const learningProgress = course?.learningProgress;
  const completionPercent = curriculum?.overallProgress?.completionPercent ??
    Math.min(100, Math.max(0, Math.round(learningProgress?.completionPercent || 0)));
  const completedClasses = curriculum?.overallProgress?.completedClasses ??
    (learningProgress?.completedClasses || 0);
  const imageUrl = getUploadUrl(course?.coverImage) || course?.coverImage || "";

  // Find next actionable chapter / resume lesson for Continue button
  const nextChapter = (curriculum?.chapters || chapters).find((ch) => !ch.completed && !ch.locked) || chapters[0];

  const handleContinueLearning = () => {
    // 1. Direct jump to resume lesson if available (Requirement 7)
    if (curriculum?.resumeLesson?.id) {
      navigate(`/courses/class/${curriculum.resumeLesson.id}`);
      return;
    }
    // 2. Fallback to chapter classes
    if (nextChapter) {
      const code = nextChapter.uniqueCode || nextChapter._id || nextChapter.id;
      navigate(`/courses/${courseId}/chapters/${code}/classes`);
    }
  };

  return (
    <div className="space-y-8 max-w-7xl mx-auto">
      {course && (
        <CourseEnquiryModal
          isOpen={enquiryModalOpen}
          onClose={() => setEnquiryModalOpen(false)}
          course={course}
        />
      )}

      {/* ── Breadcrumb Navigation ── */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs font-medium text-text-muted">
        <Link
          to="/courses"
          className="hover:text-text-primary transition-colors focus-ring rounded"
        >
          Courses
        </Link>
        <ChevronRight className="w-3.5 h-3.5 text-text-faint" />
        <span className="text-text-primary truncate max-w-[280px] sm:max-w-md font-semibold">
          {course.name}
        </span>
      </nav>

      {/* ── Course Detail Hero Dashboard ── */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        aria-label="Course Overview"
        className="relative overflow-hidden rounded-2xl border border-border bg-surface-card p-5 sm:p-7 lg:p-8"
      >
        <div className="gradient-line-top" />
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-brand-mint/5 blur-[90px]" />

        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center gap-6 lg:gap-8">
          {/* 16:9 Cover Thumbnail (1920x1080) */}
          <div
            className="relative w-full md:w-5/12 aspect-video shrink-0 rounded-xl overflow-hidden border border-border bg-surface-elevated"
            style={{ aspectRatio: "16 / 9" }}
          >
            <OptimizedImage
              src={imageUrl}
              alt={course.name}
              eager
              fetchPriority="high"
              fallback={<CourseCoverFallback type={course.type} />}
              containerClassName="h-full w-full"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-transparent" />
            <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
              <CourseTypeBadge type={course.type} size="sm" prominent />
              {isPurchased && (
                <CourseTypeBadge
                  status={completionPercent >= 100 ? "completed" : "enrolled"}
                  size="sm"
                />
              )}
            </div>
          </div>

          {/* Details & CTA Column */}
          <div className="flex-1 min-w-0 flex flex-col justify-between gap-4 w-full">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                  {String(course.type || "").trim().toLowerCase() === "recording"
                    ? "Recorded Course"
                    : "Online Course"}
                </span>
                <span className="w-1 h-1 rounded-full bg-border-default" />
                <span className="text-[10px] font-semibold uppercase tracking-wider text-brand-mint">
                  {chapters.length} {chapters.length === 1 ? "Chapter" : "Chapters"}
                </span>
                <span className="w-1 h-1 rounded-full bg-border-default" />
                <span className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                  {totalClasses} Lessons
                </span>
              </div>

              <h1 className="font-heading font-extrabold text-2xl sm:text-3xl lg:text-4xl text-text-primary tracking-tight leading-tight">
                {course.name}
              </h1>

              {course.description && (
                <p className="text-xs sm:text-sm font-medium text-text-muted leading-relaxed line-clamp-3">
                  {course.description}
                </p>
              )}
            </div>

            {/* Progress metrics if enrolled */}
            {isPurchased && (
              <div className="rounded-xl border border-border bg-surface-elevated/40 p-4 space-y-2 max-w-xl">
                <div className="flex items-center justify-between text-xs font-medium text-text-secondary">
                  <span>
                    {completionPercent >= 100 ? "Course Complete" : "Your Progress"}
                  </span>
                  <span className="font-bold text-text-primary">{completionPercent}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                  <div
                    className={`h-full rounded-full transition-all duration-700 ${completionPercent >= 100
                      ? "bg-success"
                      : "bg-gradient-to-r from-brand-mint to-brand-yellow"
                      }`}
                    style={{ width: `${completionPercent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-text-muted pt-1">
                  <span>{completedClasses} of {totalClasses} classes completed</span>
                </div>
              </div>
            )}

            {/* Primary Action Button */}
            <div className="pt-2 flex flex-wrap items-center gap-3">
              {isPurchased ? (
                <button
                  type="button"
                  onClick={handleContinueLearning}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-mint text-bg-base font-bold text-xs uppercase tracking-wider shadow-md hover:bg-brand-mint/90 transition-all cursor-pointer focus-ring"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{completionPercent >= 100 ? "Review Course" : "Continue Learning"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setEnquiryModalOpen(true)}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-yellow text-brand-navy font-bold text-xs uppercase tracking-wider shadow-md hover:bg-brand-yellow/90 transition-all cursor-pointer focus-ring"
                >
                  <HelpCircle className="w-4 h-4" />
                  <span>
                    {holdInfo.isExpired
                      ? "Resolve Expired Access"
                      : isFeeBlocked
                        ? "Resolve Access Hold"
                        : "Enquire About Course"}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      </motion.section>

      {/* ── Unlocked/Locked Guidance Notice ── */}
      {!isPurchased && holdInfo.isOnHold ? (
        <CourseHoldNotice
          source={data}
          course={course}
          variant="banner"
          onResolve={() => setEnquiryModalOpen(true)}
        />
      ) : !isPurchased && String(course.type || "").trim().toLowerCase() === "recording" ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-brand-mint/20 bg-brand-mint/5 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <BookOpen className="w-5 h-5 text-brand-mint shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-text-primary">Free Chapters Available</h3>
              <p className="text-xs text-text-muted mt-0.5">
                The first 2 chapters are open for free preview. Explore the lessons below to get started.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setEnquiryModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand-mint text-bg-base text-xs font-bold uppercase tracking-wider hover:bg-brand-mint/90 transition-all shrink-0 cursor-pointer"
          >
            Full Access Enquiry
          </button>
        </div>
      ) : !isPurchased && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-border bg-surface-card p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-warning shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-text-primary">Course Syllabus Preview</h3>
              <p className="text-xs text-text-muted mt-0.5">
                Review the modular roadmap below. Enquire to unlock live streaming sessions and materials.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setEnquiryModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand-yellow text-brand-navy text-xs font-bold uppercase tracking-wider hover:bg-brand-yellow/90 transition-all shrink-0 cursor-pointer"
          >
            Enquire Now
          </button>
        </div>
      )}

      {/* ── Chapter Roadmap Section ── */}
      <section aria-labelledby="chapter-roadmap-title" className="space-y-5">
        <div className="flex items-center justify-between border-b border-border pb-4">
          <div>
            <h2 id="chapter-roadmap-title" className="font-heading font-bold text-xl sm:text-2xl text-text-primary tracking-tight">
              Course Syllabus
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Select a chapter to view lessons and exercises
            </p>
          </div>
          <span className="text-xs font-semibold text-text-muted">
            {chapters.length} Modules
          </span>
        </div>

        {chapters.length === 0 ? (
          <div className="rounded-2xl border border-border bg-surface-card p-10 text-center">
            <p className="text-text-muted text-sm font-medium">
              No chapters have been published for this course yet.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5 w-full">
            {(curriculum?.chapters || chapters).map((chapter, index) => {
              const code = chapter.uniqueCode || chapter._id || chapter.id;
              return (
                <ChapterCard
                  key={code || index}
                  chapter={chapter}
                  index={index}
                  onOpen={() =>
                    navigate(`/courses/${courseId}/chapters/${code}/classes`)
                  }
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export default CourseChapters;
