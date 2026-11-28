import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  Layers,
  TrendingUp,
  Zap,
  ArrowRight,
  Sparkles,
  RefreshCw,
  Lock,
} from "lucide-react";
import api from "../../services/api";
import ProfileNav from "../../components/profile/ProfileNav";
import EmptyState from "../../components/ui/EmptyState";
import { buildCourseViewError } from "../../utils/courseUi";

const formatMinutes = (minutes) => {
  const safeMinutes = Math.max(0, Math.round(Number(minutes) || 0));
  if (safeMinutes < 60) return `${safeMinutes} min`;
  const hours = Math.floor(safeMinutes / 60);
  const remaining = safeMinutes % 60;
  return remaining ? `${hours}h ${remaining}m` : `${hours}h`;
};

function StatCard({ icon: Icon, label, value, delay = 0 }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay }}
      className="rounded-2xl border border-border bg-surface-card p-5 flex items-center justify-between relative overflow-hidden group hover:border-brand-mint/20 transition-all shadow-sm"
    >
      <div className="gradient-line-top" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-1">
          {label}
        </p>
        <p className="text-xl sm:text-2xl font-heading font-extrabold text-text-primary truncate">
          {value}
        </p>
      </div>
      <div className="h-11 w-11 rounded-xl bg-brand-mint/8 border border-brand-mint/15 flex items-center justify-center text-brand-mint shrink-0 ml-3 group-hover:scale-105 group-hover:bg-brand-mint/12 transition-all">
        <Icon className="w-5 h-5" />
      </div>
    </motion.div>
  );
}

export default function MyLearning() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorState(null);
    try {
      const res = await api.get("/courses/my-learning");
      if (mountedRef.current) {
        setData(res.data);
      }
    } catch (error) {
      console.error("Failed to load learning data:", error);
      const parsed = buildCourseViewError(error, {
        fallbackMessage: "Unable to load your learning progress right now.",
      });
      if (!parsed.isCancelled && mountedRef.current) {
        setErrorState(parsed);
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-6 sm:space-y-8 max-w-7xl mx-auto animate-pulse">
        <div className="h-14 bg-surface-card rounded-2xl border border-border" />
        <div className="h-44 bg-surface-card rounded-2xl border border-border" />
        <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-24 bg-surface-card rounded-2xl border border-border" />
          ))}
        </div>
        <div className="h-64 bg-surface-card rounded-2xl border border-border" />
      </div>
    );
  }

  if (errorState) {
    return (
      <div className="space-y-6 sm:space-y-8 max-w-7xl mx-auto">
        <ProfileNav />
        <div className="rounded-2xl border border-border bg-surface-card p-8 sm:p-12 text-center max-w-lg mx-auto space-y-5 shadow-lg">
          <div className="w-12 h-12 rounded-2xl bg-surface-elevated border border-border flex items-center justify-center mx-auto text-brand-mint">
            {errorState.isAuthError ? <Lock className="w-5 h-5 text-warning" /> : <RefreshCw className="w-5 h-5" />}
          </div>
          <div className="space-y-1.5">
            <h2 className="font-heading font-bold text-lg text-text-primary">
              {errorState.isAuthError
                ? "Session Expired"
                : errorState.isRateLimited
                  ? "Too Many Requests"
                  : "Unable to Load Progress"}
            </h2>
            <p className="text-xs sm:text-sm text-text-muted leading-relaxed">
              {errorState.message}
            </p>
          </div>
          <div className="flex items-center justify-center gap-3">
            {errorState.isAuthError ? (
              <button
                type="button"
                onClick={() => navigate("/login")}
                className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-brand-mint text-brand-navy text-xs font-bold uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer"
              >
                Sign In
              </button>
            ) : (
              <button
                type="button"
                onClick={load}
                className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-brand-mint text-brand-navy text-xs font-bold uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Try Again
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate("/courses")}
              className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-surface-elevated border border-border text-text-primary text-xs font-semibold hover:bg-surface-card transition-all cursor-pointer"
            >
              Browse Courses
            </button>
          </div>
        </div>
      </div>
    );
  }

  const summary = data?.summary || {};
  const courses = data?.courses || [];
  const completion = summary.overallCompletionPercent || 0;

  return (
    <div className="space-y-6 sm:space-y-8 max-w-7xl mx-auto">
      {/* ── Sub-Navigation ── */}
      <ProfileNav />

      {/* ── Hero Header ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="relative overflow-hidden rounded-2xl bg-surface-card border border-border shadow-sm"
      >
        <div className="gradient-line-top" />
        <div className="absolute top-0 right-0 w-[350px] h-[350px] bg-brand-mint/5 rounded-full blur-[120px] pointer-events-none" />

        <div className="relative p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-lg bg-brand-mint/8 border border-brand-mint/15 px-3 py-1.5 text-xs font-bold text-brand-mint uppercase tracking-wider">
              <TrendingUp className="w-3.5 h-3.5" />
              Learning Progress & Velocity
            </div>
            <h1 className="font-heading font-black text-3xl sm:text-4xl md:text-5xl text-text-primary tracking-tight leading-none">
              Course Progress
            </h1>
            <p className="text-xs sm:text-sm text-text-muted max-w-xl leading-relaxed">
              Track lecture completions, stream watch time, and completion rates across all your enrolled Zeitnah curricula.
            </p>
          </div>

          {/* Circular progress */}
          <div className="relative h-28 w-28 sm:h-32 sm:w-32 mx-auto sm:mx-0 shrink-0">
            <svg className="w-full h-full -rotate-90 text-border" viewBox="0 0 120 120">
              <circle
                cx="60"
                cy="60"
                r="52"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.4"
                strokeWidth="8"
              />
              <motion.circle
                cx="60"
                cy="60"
                r="52"
                fill="none"
                stroke="url(#progressGrad)"
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={`${2 * Math.PI * 52}`}
                initial={{ strokeDashoffset: 2 * Math.PI * 52 }}
                animate={{
                  strokeDashoffset: 2 * Math.PI * 52 * (1 - completion / 100),
                }}
                transition={{ duration: 1.2, ease: "easeOut" }}
              />
              <defs>
                <linearGradient id="progressGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#9FD5B2" />
                  <stop offset="100%" stopColor="#F6ED4A" />
                </linearGradient>
              </defs>
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl sm:text-3xl font-heading font-black text-text-primary">
                {completion}%
              </span>
              <span className="text-[9px] font-bold uppercase tracking-wider text-text-muted mt-0.5">
                Overall
              </span>
            </div>
          </div>
        </div>
      </motion.section>

      {/* ── Stats Grid ── */}
      <div className="grid gap-3.5 sm:gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard icon={BookOpen} label="Total Courses" value={summary.totalCourses || 0} delay={0} />
        <StatCard icon={CheckCircle2} label="Completed Courses" value={summary.completedCourses || 0} delay={0.05} />
        <StatCard icon={TrendingUp} label="Active Courses" value={summary.activeCourses || 0} delay={0.1} />
        <StatCard icon={Clock} label="Watch Time" value={formatMinutes(summary.totalWatchMinutes || 0)} delay={0.15} />
        <StatCard icon={Layers} label="Total Classes" value={summary.totalClasses || 0} delay={0.2} />
        <StatCard icon={Award} label="Classes Done" value={summary.completedClasses || 0} delay={0.25} />
        <StatCard icon={Zap} label="Learning Streak" value={`${summary.learningStreak || 0} days`} delay={0.3} />
        <StatCard icon={Sparkles} label="Overall Completion" value={`${completion}%`} delay={0.35} />
      </div>

      {/* ── Course Progress List ── */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
        className="rounded-2xl border border-border bg-surface-card p-6 sm:p-7 relative overflow-hidden shadow-sm"
      >
        <div className="gradient-line-top" />

        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-heading font-bold text-text-primary">
              Enrolled Curricula
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Click any course to resume learning right where you left off
            </p>
          </div>

          <span className="rounded-full border border-brand-mint/20 bg-brand-mint/8 px-3 py-1 text-xs font-bold uppercase tracking-wider text-brand-mint font-mono">
            {summary.completedClasses || 0} / {summary.totalClasses || 0} Classes Done
          </span>
        </div>

        <div className="space-y-4 w-full">
          {courses.length ? (
            courses.map((course) => {
              const progress = course.learningProgress || {};
              const percent = progress.completionPercent || 0;
              return (
                <Link
                  key={course._id}
                  to={`/courses/${course._id}`}
                  className="block rounded-xl border border-border bg-surface-elevated/40 p-4 sm:p-5 hover:border-brand-mint/25 hover:bg-surface-card transition-all group cursor-pointer"
                >
                  <div className="mb-3 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="font-semibold text-text-primary text-base sm:text-lg tracking-tight truncate group-hover:text-brand-mint transition-colors">
                        {course.name}
                      </h3>
                      <p className="mt-1 text-xs font-medium text-text-muted">
                        {progress.completedClasses || 0} of {progress.totalClasses || 0} classes completed
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-sm font-bold text-brand-mint bg-brand-mint/8 px-2.5 py-0.5 rounded-lg border border-brand-mint/15 font-mono">
                        {percent}%
                      </span>
                      <ArrowRight className="w-4 h-4 text-text-muted group-hover:text-brand-mint group-hover:translate-x-1 transition-all" />
                    </div>
                  </div>

                  <div className="h-2 w-full overflow-hidden rounded-full bg-surface-card border border-border/40">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${percent}%` }}
                      transition={{ duration: 0.6, ease: "easeOut" }}
                      className="h-full rounded-full bg-gradient-to-r from-brand-mint to-brand-yellow"
                    />
                  </div>
                </Link>
              );
            })
          ) : (
            <EmptyState
              icon={BookOpen}
              title="No Enrolled Courses Found"
              description="Explore the Zeitnah catalog and enroll in your first course to begin tracking your learning progress."
              action={() => navigate("/courses")}
              actionLabel="Explore Catalog"
            />
          )}
        </div>
      </motion.div>
    </div>
  );
}