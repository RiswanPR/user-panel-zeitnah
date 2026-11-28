import { useState, memo } from "react";
import { motion } from "framer-motion";
import {
  BookOpen,
  CheckCircle2,
  HelpCircle,
  Play,
  ArrowRight,
  TrendingUp,
  Sparkles,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import OptimizedImage from "../ui/OptimizedImage";
import CourseTypeBadge from "./CourseTypeBadge";
import CourseEnquiryModal from "./CourseEnquiryModal";
import CourseCoverFallback from "./CourseCoverFallback";
import CourseHoldNotice from "./CourseHoldNotice";
import ZeitnahZMotif from "./ZeitnahZMotif";
import ZeitnahTopographyPattern from "./ZeitnahTopographyPattern";
import { getUploadUrl } from "../../utils/courseUi";
import { useCardSpotlight } from "../../hooks/useCardSpotlight";

/**
 * FeaturedRecordingCard
 *
 * Flagship Recorded Masterclass experience.
 * Directly grounded in the Zeitnah Group of Institution Brand Guideline.
 *
 * Features & Effects:
 * - 16:9 cinematic aspect ratio container with architectural curved border
 * - Interactive mouse-tracking tactile radial spotlight in Light Mode
 * - Flowing organic contour topography watermark in editorial panel
 * - Brand Yellow (#F6ED4A) primary action CTA with tactile micro-interaction
 * - Authentic chapter count, enrollment detection, and completion percentage
 * - Subdued spatial organic Z brand watermark
 *
 * @param {object} course - Featured recorded course
 */
const FeaturedRecordingCard = memo(function FeaturedRecordingCard({ course }) {
  const navigate = useNavigate();
  const [enquiryModalOpen, setEnquiryModalOpen] = useState(false);
  const { onMouseMove, onMouseLeave, spotlightStyle } = useCardSpotlight({
    radius: 550,
  });

  if (!course) return null;

  const progress = Math.min(
    100,
    Math.max(0, Math.round(course.learningProgress?.completionPercent ?? 0))
  );
  const purchased =
    !course.feeBlocked &&
    (!!course.purchased ||
      !!course.isPurchased ||
      !!course.isEnrolled);
  const completed = purchased && progress >= 100;
  const chapterCount = course.chapters?.length ?? 0;

  const imageUrl = getUploadUrl(course.coverImage) || course.coverImage || "";

  const handleCardClick = () => navigate(`/courses/${course._id}/chapters`);

  const handleCTA = (e) => {
    e.stopPropagation();
    if (purchased) {
      navigate(`/courses/${course._id}/chapters`);
    } else {
      setEnquiryModalOpen(true);
    }
  };

  const easePremium = [0.16, 1, 0.3, 1];

  return (
    <>
      <motion.article
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: easePremium }}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onClick={handleCardClick}
        tabIndex={0}
        role="button"
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleCardClick();
          }
        }}
        aria-label={`Featured masterclass: ${course.name}`}
        className="group relative overflow-hidden rounded-3xl border border-border hover:border-emerald-600/40 dark:hover:border-brand-mint/40 bg-surface-card zn-gradient-card-subtle cursor-pointer transition-all duration-300 shadow-md hover:shadow-xl hover:-translate-y-0.5 focus-ring"
      >
        {/* Subtle accent hairline */}
        <div className="zn-hairline-mint" />

        {/* ── INTERACTIVE MOUSE SPOTLIGHT (Light Mode Tactile Sheen) ── */}
        <div
          className="pointer-events-none absolute inset-0 z-0"
          style={spotlightStyle}
        />

        {/* Ambient Glows */}
        <div className="pointer-events-none absolute -right-24 -top-24 w-80 h-80 rounded-full bg-brand-yellow/12 blur-[100px]" />
        <div className="pointer-events-none absolute -left-12 bottom-0 w-72 h-72 rounded-full bg-brand-mint/12 blur-[90px]" />

        {/* Brand Topography Contour Lines Watermark */}
        <div className="pointer-events-none absolute right-0 top-0 w-80 h-80 opacity-20 dark:opacity-10 z-0">
          <ZeitnahTopographyPattern variant="mint" opacity={0.3} animated={true} />
        </div>

        {/* Spatial Z Motif watermark */}
        <div className="pointer-events-none absolute right-4 bottom-4 w-72 h-72 select-none opacity-[0.035] group-hover:opacity-[0.07] transition-opacity duration-500 z-0">
          <ZeitnahZMotif variant="gradient" className="w-full h-full rotate-12" />
        </div>

        {/* ── LAYOUT: 16:9 Media Left / Editorial Content Right ── */}
        <div className="relative z-10 flex flex-col lg:flex-row items-stretch">
          {/* ── MEDIA CONTAINER (Strict 16:9 with Architectural Curve) ── */}
          <div
            className="relative w-full lg:w-1/2 shrink-0 aspect-video overflow-hidden bg-surface-elevated"
            style={{ aspectRatio: "16 / 9" }}
          >
            {/* Top Badges */}
            <div className="absolute left-4 top-4 z-20 flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-black/75 px-3 py-1 text-[10px] font-mono font-bold uppercase tracking-wider text-brand-yellow backdrop-blur-md shadow-sm">
                <span className="w-2 h-2 rounded-full bg-brand-yellow shadow-[0_0_8px_#F6ED4A]" />
                FLAGSHIP MASTERCLASS
              </span>
              <CourseTypeBadge type={course.type} size="sm" prominent />
            </div>

            {/* Cinematic Cover Image */}
            <OptimizedImage
              src={imageUrl}
              alt={course.name}
              eager
              fetchPriority="high"
              fallback={<CourseCoverFallback type={course.type || "recording"} />}
              containerClassName="h-full w-full"
              className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
            />

            {/* Dark gradient overlay blending with panel */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent dark:lg:bg-gradient-to-r dark:lg:from-transparent dark:lg:via-black/40 dark:lg:to-black/60 pointer-events-none" />
          </div>

          {/* ── EDITORIAL CONTENT PANEL ── */}
          <div className="relative z-10 flex flex-1 flex-col justify-between p-6 sm:p-8 lg:p-10 space-y-6">
            <div className="space-y-4">
              {/* Telemetry Status & Chapter Count */}
              <div className="flex items-center justify-between gap-3 text-xs font-mono">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">
                    <Sparkles className="w-3 h-3 text-emerald-700 dark:text-brand-mint" />
                    CURRICULUM SPEC
                  </span>
                  {purchased && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider border ${completed
                        ? "border-emerald-600/30 bg-emerald-600/10 text-emerald-800 dark:border-brand-mint/30 dark:bg-brand-mint/15 dark:text-brand-mint"
                        : "border-amber-600/30 bg-amber-500/15 text-amber-900 dark:border-brand-yellow/30 dark:bg-brand-yellow/15 dark:text-brand-yellow"
                        }`}
                    >
                      {completed && <CheckCircle2 className="w-2.5 h-2.5" />}
                      {completed ? "Completed" : "Enrolled"}
                    </span>
                  )}
                </div>

                <div className="inline-flex items-center gap-1.5 text-brand-primary dark:text-brand-mint font-semibold bg-emerald-600/10 dark:bg-brand-mint/10 px-2.5 py-1 rounded-lg border border-emerald-600/25 dark:border-brand-mint/20">
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>
                    {chapterCount} {chapterCount === 1 ? "Chapter" : "Chapters"}
                  </span>
                </div>
              </div>

              {/* Course Title */}
              <h3 className="font-heading text-2xl sm:text-3xl lg:text-4xl font-extrabold text-brand-navy dark:text-text-primary tracking-tight leading-[1.05] line-clamp-2 group-hover:text-brand-primary dark:group-hover:text-brand-mint transition-colors">
                {course.name}
              </h3>

              {/* Description */}
              <p className="text-xs sm:text-sm font-medium leading-relaxed text-text-secondary line-clamp-3">
                {course.description ||
                  "Master advanced modular concepts and production architecture with comprehensive hands-on instruction."}
              </p>
            </div>

            {/* Access Hold Notice if enrolled course has fee/expired hold */}
            {!purchased && (course.feeBlocked || course.isExpired) && (
              <CourseHoldNotice course={course} variant="card" />
            )}

            {/* Progress section if enrolled */}
            {purchased && (
              <div className="rounded-2xl border border-border bg-surface-elevated/60 backdrop-blur-xs p-4 space-y-2.5 shadow-xs">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="inline-flex items-center gap-1.5 text-text-muted text-[10px] uppercase">
                    <TrendingUp className="w-3.5 h-3.5 text-emerald-700 dark:text-brand-mint" />
                    Course Progress
                  </span>
                  <span className="font-bold font-mono text-text-primary">{progress}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-card border border-border/40">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-brand-mint transition-all duration-700 ease-out"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}

            {/* ── ACTION CTAs ── */}
            <div className="pt-2">
              {purchased ? (
                <button
                  type="button"
                  onClick={handleCTA}
                  className="w-full inline-flex items-center justify-center gap-3 px-6 py-4 rounded-2xl bg-brand-yellow text-brand-navy font-heading font-extrabold text-xs uppercase tracking-wider shadow-lg hover:bg-brand-yellow/90 hover:shadow-[0_0_28px_rgba(246,237,74,0.4)] transition-all cursor-pointer active:scale-[0.98] min-h-[44px]"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{completed ? "Review Course" : "Continue Learning"}</span>
                  <ArrowRight className="w-4 h-4 ml-auto" />
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(`/courses/${course._id}/chapters`);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl py-3.5 px-4 text-xs font-heading font-extrabold uppercase tracking-wider bg-brand-yellow text-brand-navy hover:bg-brand-yellow/90 shadow-md hover:shadow-[0_0_24px_rgba(246,237,74,0.35)] transition-all cursor-pointer active:scale-[0.98] min-h-[44px]"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    View Course
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEnquiryModalOpen(true);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl py-3.5 px-4 text-xs font-mono font-bold uppercase tracking-wider border border-border bg-surface-elevated text-text-primary hover:bg-surface-card hover:border-brand-mint/50 transition-all cursor-pointer active:scale-[0.98] min-h-[44px]"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-emerald-700 dark:text-brand-mint" />
                    Enquire
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </motion.article>

      <CourseEnquiryModal
        isOpen={enquiryModalOpen}
        onClose={() => setEnquiryModalOpen(false)}
        course={course}
      />
    </>
  );
});

export default FeaturedRecordingCard;
