import { memo, useMemo } from "react";
import { motion } from "framer-motion";
import { CheckCircle2, TrendingUp, Layers, BookOpen } from "lucide-react";

/**
 * LearningProgressStrip
 *
 * Information strip computing real learning intelligence from enrolled courses.
 * Displays only authentic data from the API:
 * - Enrolled courses count
 * - Real calculated average progress
 * - Completed courses count (completionPercent >= 100)
 * - In-progress courses count
 *
 * @param {Array} courses - Full courses list from API
 */
const LearningProgressStrip = memo(function LearningProgressStrip({ courses = [] }) {
  const telemetry = useMemo(() => {
    const enrolled = courses.filter(
      (c) =>
        !c.feeBlocked &&
        (!!c.purchased || !!c.isPurchased || !!c.isEnrolled)
    );

    if (enrolled.length === 0) return null;

    const progressValues = enrolled
      .map((c) => c.learningProgress?.completionPercent)
      .filter((p) => typeof p === "number" && !isNaN(p));

    const avg =
      progressValues.length > 0
        ? Math.round(
          progressValues.reduce((sum, v) => sum + v, 0) / progressValues.length
        )
        : 0;

    const completed = enrolled.filter(
      (c) => (c.learningProgress?.completionPercent ?? 0) >= 100
    ).length;

    const inProgress = enrolled.filter((c) => {
      const p = c.learningProgress?.completionPercent ?? 0;
      return p > 0 && p < 100;
    }).length;

    return {
      enrolledCount: enrolled.length,
      averageProgress: Math.min(100, Math.max(0, avg)),
      completedCount: completed,
      inProgressCount: inProgress,
    };
  }, [courses]);

  if (!telemetry || telemetry.enrolledCount === 0) {
    return null;
  }

  const easePremium = [0.16, 1, 0.3, 1];
  const metricCards = [
    {
      id: "enrolled",
      label: "Enrolled",
      value: String(telemetry.enrolledCount).padStart(2, "0"),
      icon: BookOpen,
      iconClass: "text-slate-300",
      valueClass: "text-white",
    },
    {
      id: "active",
      label: "Active Tracks",
      value: String(telemetry.inProgressCount).padStart(2, "0"),
      icon: Layers,
      iconClass: "text-[#f6ed4a]",
      valueClass: "text-white",
    },
    {
      id: "completed",
      label: "Completed",
      value: String(telemetry.completedCount).padStart(2, "0"),
      icon: CheckCircle2,
      iconClass: "text-[#9fd5b2]",
      valueClass: "text-white",
    },
  ];

  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: easePremium }}
      aria-label="Student Learning Progress Intelligence"
      className="w-full"
    >
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#070B14] via-[#0B111E] to-[#040607] p-4 sm:p-5 lg:px-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_20px_50px_rgba(0,0,0,0.45)]">
        {/* Top directional hairline highlight */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-[#9fd5b2]/55 to-transparent"
        />

        {/* Ambient directional/radial lighting */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 -left-12 w-56 h-56 rounded-full bg-[#9fd5b2]/12 blur-[70px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-20 right-16 w-64 h-64 rounded-full bg-[#6C2BFF]/12 blur-[80px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-14 right-4 w-44 h-44 rounded-full bg-[#f6ed4a]/8 blur-[70px]"
        />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-5">
          {/* ── Left Indicator Label ── */}
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#9fd5b2]/20 via-[#9fd5b2]/10 to-[#6C2BFF]/15 border border-[#9fd5b2]/30 flex items-center justify-center text-[#9fd5b2] shrink-0 shadow-[0_0_20px_rgba(159,213,178,0.16)]">
              <TrendingUp className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="block text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-[#9fd5b2]/85">
                LEARNING TELEMETRY
              </span>
              <h3 className="text-sm sm:text-base font-heading font-extrabold text-white tracking-tight uppercase">
                Active Learning Progress
              </h3>
            </div>
          </div>

          {/* ── Metric Grid ── */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-6 items-center">
            {metricCards.map(({ id, label, value, icon: Icon, iconClass, valueClass }) => (
              <div key={id} className="border-l border-white/10 pl-3 min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 uppercase tracking-wider">
                  <Icon className={`w-3 h-3 shrink-0 ${iconClass}`} />
                  <span className="truncate">{label}</span>
                </div>
                <p className={`font-heading font-extrabold text-lg sm:text-xl font-mono mt-0.5 tabular-nums ${valueClass}`}>
                  {value}
                </p>
              </div>
            ))}

            {/* 4. Average Progress */}
            <div className="border-l border-white/10 pl-3 min-w-0">
              <div className="text-[10px] font-mono text-slate-400 uppercase tracking-wider truncate">
                Average Completion
              </div>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="font-heading font-extrabold text-lg sm:text-xl text-[#9fd5b2] font-mono tabular-nums">
                  {telemetry.averageProgress}%
                </span>
                <div className="w-16 h-1.5 rounded-full bg-white/10 border border-white/10 overflow-hidden hidden sm:block">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#9fd5b2] via-[#6C2BFF]/80 to-[#f6ed4a]"
                    style={{ width: `${telemetry.averageProgress}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </motion.section>
  );
});

export default LearningProgressStrip;
