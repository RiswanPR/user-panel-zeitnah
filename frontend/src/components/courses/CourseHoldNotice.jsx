import { Lock, CalendarClock } from "lucide-react";
import { getCourseAccessHoldInfo } from "../../utils/courseUi";

/**
 * Shared compact or full-banner indicator showing the actual sanitized
 * Finance Panel course access denial / expiration reason.
 */
export default function CourseHoldNotice({
  source,
  course,
  variant = "card",
  onResolve,
  actionLabel = "Contact Support",
}) {
  const hold = getCourseAccessHoldInfo(source || course, course);
  if (!hold.isOnHold) return null;

  if (variant === "banner") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="course-access-hold-banner"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-warning/35 bg-warning/10 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3 min-w-0">
          <Lock className="w-5 h-5 text-warning shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-text-primary">{hold.title}</h3>
              <span
                className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider border ${
                  hold.isExpired
                    ? "border-danger/35 bg-danger/10 text-danger"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:border-brand-yellow/35 dark:bg-brand-yellow/15 dark:text-brand-yellow"
                }`}
              >
                {hold.statusBadge}
              </span>
            </div>

            <p className="text-xs sm:text-[13px] font-medium text-text-primary/90 leading-relaxed break-words">
              {hold.reason}
            </p>

            {hold.dateNote && (
              <p className="inline-flex items-center gap-1.5 text-[11px] font-mono text-text-muted pt-0.5">
                <CalendarClock className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
                <span>{hold.dateNote}</span>
              </p>
            )}
          </div>
        </div>

        {typeof onResolve === "function" && (
          <button
            type="button"
            onClick={onResolve}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-brand-yellow text-brand-navy text-xs font-bold uppercase tracking-wider hover:bg-brand-yellow/90 transition-all shrink-0 cursor-pointer"
          >
            {actionLabel}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="course-card-hold-notice"
      className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 space-y-0.5"
    >
      <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-amber-900 dark:text-brand-yellow">
        <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>{hold.statusBadge}</span>
      </div>
      <p className="text-[11px] text-text-primary/90 leading-snug line-clamp-2 break-words">
        {hold.reason}
      </p>
    </div>
  );
}
