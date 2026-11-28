import { useContext } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { AuthContext } from "../../../context/AuthContext";
import { normalizeUserRole } from "../../../utils/roleNavigation";

/**
 * Premium loading screen for protected route authentication and role-restricted checks.
 */
function ProtectedRoute({ children, allowedRoles, redirectTo = "/jobs" }) {
  const { user, loading, sessionUnavailable, retryAuth } = useContext(AuthContext);
  const location = useLocation();

  if (loading) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-bg-base">
        {/* Ambient glow */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[400px] h-[400px] bg-brand-mint/5 rounded-full blur-[120px] pointer-events-none" />

        {/* Logo */}
        <div className="relative mb-8 flex flex-col items-center gap-3">
          <div className="w-16 h-16 rounded-2xl border border-brand-mint/30 overflow-hidden shadow-2xl bg-bg-surface flex items-center justify-center animate-pulse">
            <img
              src="/zeitnah-logo.png"
              alt="Zeitnah Logo"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="font-heading font-black text-lg tracking-widest uppercase text-text-primary">Zeitnah</span>
        </div>

        {/* Premium spinner */}
        <div className="relative">
          <div className="w-10 h-10 rounded-full border-2 border-white/[0.06]" />
          <div className="absolute inset-0 w-10 h-10 rounded-full border-2 border-transparent border-t-brand-mint animate-spin" />
        </div>

        <p className="mt-5 text-xs font-semibold uppercase tracking-widest text-text-muted animate-pulse">
          Loading your workspace...
        </p>
      </div>
    );
  }

  if (!user && sessionUnavailable) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-bg-base text-text-primary px-6 text-center">
        <div className="max-w-sm w-full rounded-2xl border border-border bg-surface-card p-6 space-y-4 shadow-xl">
          <h2 className="font-heading font-bold text-lg text-text-primary">
            Connection Interrupted
          </h2>
          <p className="text-sm text-text-secondary leading-relaxed">
            Unable to verify your session right now due to a temporary network or server issue.
          </p>
          <button
            type="button"
            onClick={retryAuth}
            className="w-full px-4 py-2.5 min-h-[44px] rounded-xl bg-brand-mint text-brand-navy font-bold text-xs uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    // Preserve intended destination path so Safari / external login returns directly to the target lesson
    try {
      if (typeof window !== "undefined" && location.pathname && location.pathname !== "/login") {
        sessionStorage.setItem("zeitnah_auth_redirect", location.pathname + (location.search || ""));
      }
    } catch {
      // Session storage quota or private browsing fallback
    }
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (allowedRoles && allowedRoles.length > 0) {
    const userRole = normalizeUserRole(user);
    if (!allowedRoles.includes(userRole)) {
      return <Navigate to={redirectTo} replace />;
    }
  }

  return children;
}

export default ProtectedRoute;