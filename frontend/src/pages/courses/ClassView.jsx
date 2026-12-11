import { createPlaybackTelemetry } from '../../utils/playbackTelemetry.mjs';
import {
  PLAYBACK_STATES,
  hasVerifiedTimeAdvancement,
  createRetryGuardState,
  getRetryUiSnapshot,
  beginRetryAttempt,
  finishRetryAttempt,
} from '../../utils/playbackLifecycle.mjs';
import React, { Component, useEffect, useRef, useState, useContext, useCallback, useMemo } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  WifiOff,
  Clock,
  AlertTriangle,
  Send,
  Loader2,
  X,
  Keyboard,
  List,
  Lock,
  Sparkles,
  BookOpen,
} from "lucide-react";
import api, { getRefreshedToken } from "../../services/api";
import {
  formatDuration,
  getBunnyEmbedUrl,
  getClassVideoSource,
  getUploadUrl,
  getVdoCipherEmbedUrl,
  isTrustedVdoCipherOrigin,
  formatVdoPlayerError,
  getCourseAccessHoldInfo,
  isZeitnahNativeApp,
  createProgressSnapshot,
  sanitizeProgressPayload,
  isWorkspaceResponseStale,
  resolveProgressEndpoint,
  shouldSyncProgressRefs,
  isReloadRequestSuperseded,
  mergePendingSaveOptions,
  buildClassLoadError,
} from "../../utils/courseUi";
import { calculatePlaybackProgress } from "../../utils/playerUnits";
import { AuthContext } from "../../context/AuthContext";
import { useToast } from "../../components/ui/Toast";
import storage, { getApiBaseUrl, getDeviceId, getBrowserFingerprint } from "../../services/storage";
import { getErrorBuffer, getBrowserInfo } from "../../utils/errorCapture";
import { isChunkLoadError } from "../../utils/lazyWithRetry";
import ChunkLoadRecoveryFallback from "../../components/common/ChunkLoadRecoveryFallback";
import {
  runPwaVideoDiagnostics,
  recordOtpStatus,
  recordVdoError,
} from "../../utils/pwaVideoDiagnostics";

// Modular Classroom Components
import LearningHeader from "../../components/classroom/LearningHeader";
import VideoStage from "../../components/classroom/VideoStage";
import CurriculumSidebar, { CurriculumDrawer } from "../../components/classroom/CurriculumSidebar";
import LessonTabs from "../../components/classroom/LessonTabs";
import LessonNavigation from "../../components/classroom/LessonNavigation";
import ChapterCompleteModal from "../../components/classroom/ChapterCompleteModal";
import KeyboardShortcutsModal from "../../components/classroom/KeyboardShortcutsModal";
import ResourcePreviewModal from "../../components/classroom/ResourcePreviewModal";
import useCourseCurriculum from "../../hooks/useCourseCurriculum";

const decodeJwtPayload = (token) => {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return JSON.parse(atob(padded));
};

const hasActiveKeepaliveAuth = (token) => {
  if (token) {
    try {
      const payload = decodeJwtPayload(token);
      if (!payload?.exp || payload.exp * 1000 >= Date.now()) {
        return true;
      }
    } catch {
      // Fall through to cookie session check
    }
  }
  const sessionExpiresAt = storage.getSessionExpiresAt?.();
  return Boolean(
    !storage.isNativeApp?.() &&
      sessionExpiresAt &&
      Date.now() < new Date(sessionExpiresAt).getTime()
  );
};

const flushSnapshotWithKeepalive = (snapshot, fallbackClassId) => {
  if (!snapshot || snapshot.isFreePreview) return;
  const token = storage.getAccessToken();
  const targetLessonId = snapshot?.classId || fallbackClassId;
  if (!targetLessonId || !hasActiveKeepaliveAuth(token)) return;

  let isTokenValid = false;
  if (token) {
    try {
      const payload = decodeJwtPayload(token);
      isTokenValid = !payload?.exp || payload.exp * 1000 >= Date.now();
    } catch {
      isTokenValid = false;
    }
  }

  const { targetClassId, body } = sanitizeProgressPayload(snapshot, targetLessonId);
  const baseUrl = api.defaults.baseURL || getApiBaseUrl();
  const endpoint = resolveProgressEndpoint(targetClassId, baseUrl);
  if (!endpoint || !body) return;

  void fetch(endpoint, {
    method: "POST",
    credentials: "include",
    headers: {
      ...(isTokenValid && token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => { });
};

const clearLessonRuntimeRefs = (refs) => {
  if (refs.autoplayTimeoutRef?.current) {
    clearTimeout(refs.autoplayTimeoutRef.current);
    refs.autoplayTimeoutRef.current = null;
  }
  if (refs.reloadSequenceRef) refs.reloadSequenceRef.current++;
  if (refs.latestSnapshotRef) refs.latestSnapshotRef.current = null;
  if (refs.savedProgressBaseRef) refs.savedProgressBaseRef.current = { coveredSeconds: 0, watchedSeconds: 0 };
  if (refs.lastSyncedRef) {
    refs.lastSyncedRef.current = {
      currentTime: 0,
      duration: 0,
      totalCovered: 0,
      totalPlayed: 0,
    };
  }
  if (refs.playerRef) refs.playerRef.current = null;
  if (refs.s3PlayerRef) refs.s3PlayerRef.current = null;
  if (refs.s3ProgressRef) {
    refs.s3ProgressRef.current = {
      lastSaveTime: 0,
      lastCurrentTime: 0,
      saveInFlight: false,
      sessionElapsed: 0,
      lastTickTime: 0,
      maxCoveredSeconds: 0,
      completedPersisted: false,
      hasTriggeredCompletionModal: false,
      pendingCompletion: null,
    };
  }
};

function loadVdoCipherApi() {
  if (window.VdoPlayer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-vdocipher-api="true"]');
    if (existing) {
      if (window.VdoPlayer) {
        resolve();
        return;
      }
      let settled = false;
      const onLoad = () => {
        settled = true;
        resolve();
      };
      const onError = () => {
        settled = true;
        existing.remove();
        reject(new Error("VdoCipher script failed to load"));
      };
      existing.addEventListener("load", onLoad, { once: true });
      existing.addEventListener("error", onError, { once: true });
      setTimeout(() => {
        if (!settled) {
          existing.removeEventListener("load", onLoad);
          existing.removeEventListener("error", onError);
          if (window.VdoPlayer) {
            resolve();
          } else {
            existing.remove();
            const script = document.createElement("script");
            script.src = "https://player.vdocipher.com/v2/api.js";
            script.async = true;
            script.dataset.vdocipherApi = "true";
            script.onload = () => resolve();
            script.onerror = () => {
              script.remove();
              reject(new Error("VdoCipher script failed to load"));
            };
            document.body.appendChild(script);
          }
        }
      }, 3000);
      return;
    }
    const script = document.createElement("script");
    script.src = "https://player.vdocipher.com/v2/api.js";
    script.async = true;
    script.dataset.vdocipherApi = "true";
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error("VdoCipher script failed to load"));
    };
    document.body.appendChild(script);
  });
}

/**
 * Ultra-Premium Classroom Recovery Card
 * Replaces generic error boundary screens with a private luxury learning recovery state.
 */
function ClassroomRecoveryCard({
  title,
  message,
  onRetry,
  onBack,
  onReport,
  isTimeout,
  isAccessDenied,
  isAuthError,
  retryLabel,
  backLabel,
}) {
  return (
    <div className="min-h-[70vh] flex items-center justify-center p-4 sm:p-6">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.25, ease: "easeOut" }}
        className="w-full max-w-lg rounded-3xl border border-border bg-surface-card backdrop-blur-xl p-8 sm:p-10 text-center shadow-2xl relative overflow-hidden"
      >
        {/* Subtle ambient lighting */}
        <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-64 h-32 bg-brand-mint/10 rounded-full blur-3xl pointer-events-none" />

        <div className="w-14 h-14 rounded-2xl bg-surface-elevated border border-border flex items-center justify-center mx-auto mb-5 text-brand-mint shadow-inner">
          {isAccessDenied || isAuthError ? (
            <Lock className="w-7 h-7 text-warning" />
          ) : isTimeout ? (
            <Clock className="w-7 h-7 text-brand-yellow" />
          ) : (
            <Sparkles className="w-7 h-7 text-brand-mint" />
          )}
        </div>

        <div className="space-y-2 mb-8">
          <h2 className="text-xl sm:text-2xl font-heading font-extrabold text-text-primary tracking-tight">
            {title || "Something interrupted your lesson"}
          </h2>
          <p className="text-xs sm:text-sm text-text-muted max-w-sm mx-auto leading-relaxed">
            {message || "We couldn't load this learning session. Please try again or return to your course syllabus."}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          {onRetry && !isAccessDenied && (
            <button
              type="button"
              onClick={onRetry}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-brand-mint text-bg-base font-bold text-xs uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer shadow-lg shadow-brand-mint/10 focus-ring min-h-[44px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {retryLabel || "Try Again"}
            </button>
          )}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-border bg-surface-elevated hover:bg-surface-card text-text-primary text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer focus-ring min-h-[44px]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {backLabel || "Course Syllabus"}
            </button>
          )}
        </div>

        {onReport && !isAccessDenied && (
          <div className="mt-6 pt-5 border-t border-border">
            <button
              type="button"
              onClick={onReport}
              className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text-primary transition-colors cursor-pointer min-h-[44px]"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-brand-yellow/80" />
              <span>Report playback issue</span>
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}

class ClassViewErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, isChunkError: false };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      error,
      isChunkError: isChunkLoadError(error),
    };
  }

  componentDidCatch(error, errorInfo) {
    if (isChunkLoadError(error)) {
      const CHUNK_RELOAD_STORAGE_KEY = "zeitnah_chunk_reload_state";
      let reloadState = null;
      try {
        const raw = sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
        if (raw) reloadState = JSON.parse(raw);
      } catch {
        // ignore
      }

      const now = Date.now();
      const hasRecentReload =
        reloadState &&
        now - reloadState.timestamp < 20000 &&
        reloadState.path === window.location.pathname;

      if (!hasRecentReload) {
        try {
          sessionStorage.setItem(
            CHUNK_RELOAD_STORAGE_KEY,
            JSON.stringify({
              timestamp: now,
              path: window.location.pathname,
              message: error.message || "classview_chunk_error",
            })
          );
        } catch {
          // ignore
        }
        window.location.reload();
        return;
      }
      return;
    }
    console.error("[ClassView ErrorBoundary Caught]:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      if (this.state.isChunkError) {
        return (
          <ChunkLoadRecoveryFallback
            onReload={() => window.location.reload()}
            onHome={() => window.location.assign("/courses")}
          />
        );
      }
      return (
        <div className="min-h-screen bg-bg-base text-text-primary flex flex-col">
          <ClassroomRecoveryCard
            title="Something interrupted your lesson"
            message="We couldn't initialize this learning session. Click below to reload your workspace."
            onRetry={() => window.location.reload()}
            onBack={() => (window.location.href = "/courses")}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

function ClassView() {
  const params = useParams();
  const { classId: routeClassId, chapter_id, chapterId, chapterCode, courseId: routeCourseId } = params;
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const toast = useToast();

  // Authoritative active class ID state
  const [activeClassId, setActiveClassId] = useState(routeClassId || null);
  const activeClassIdRef = useRef(activeClassId);
  const latestRequestedClassIdRef = useRef(activeClassId);
  const reloadSequenceRef = useRef(0);

  useEffect(() => {
    activeClassIdRef.current = activeClassId;
  }, [activeClassId]);

  // Loading & Data State
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [data, setData] = useState(null);
  const [courseChapters, setCourseChapters] = useState([]);
  const [chapterClasses, setChapterClasses] = useState([]);
  const [videoData, setVideoData] = useState(null);
  const [progressState, setProgressState] = useState(null);
  const [syncState, setSyncState] = useState("idle"); // "idle" | "saving" | "saved" | "watching" | "error"
  const [playbackState, setPlaybackState] = useState(PLAYBACK_STATES.SELECTED);
  const [vdoPlayerError, setVdoPlayerError] = useState(false);
  const [vdoReloadCount, setVdoReloadCount] = useState(0);

  // UI & Workspace State
  const [curriculumOpen, setCurriculumOpen] = useState(false);
  const [previewResource, setPreviewResource] = useState(null);
  const [chapterCompleteModalOpen, setChapterCompleteModalOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueDescription, setIssueDescription] = useState("");
  const [submittingIssue, setSubmittingIssue] = useState(false);
  const [currentVideoTime, setCurrentVideoTime] = useState(0);

  // Autoplay preference (User controlled, persisted locally, defaults to false)
  const [autoPlayNext, setAutoPlayNext] = useState(() => {
    try {
      return localStorage.getItem("zeitnah_autoplay_next") === "true";
    } catch {
      return false;
    }
  });

  // PWA Video Diagnostic Telemetry Probe on mount
  useEffect(() => {
    void runPwaVideoDiagnostics();
  }, []);

  // Ensure native video player is closed when unmounting ClassView (e.g. navigating away)
  useEffect(() => {
    return () => {
      try {
        window.ReactNativeWebView?.postMessage?.(
          JSON.stringify({ type: 'CLOSE_VDOCIPHER_NATIVE' })
        );
      } catch {
        // Ignore
      }
    };
  }, []);

  const handleToggleAutoPlay = (val) => {
    setAutoPlayNext(val);
    try {
      localStorage.setItem("zeitnah_autoplay_next", String(val));
    } catch {
      // Ignore localStorage error
    }
  };

  // Playback & Progress Refs
  const iframeRef = useRef(null);
  const [mountedIframe, setMountedIframe] = useState(null);
  const handleIframeMount = useCallback((node) => {
    iframeRef.current = node;
    setMountedIframe((prev) => (prev === node ? prev : node));
  }, []);
  const playerRef = useRef(null);
  const s3PlayerRef = useRef(null);
  const attemptTelemetryRef = useRef(null);
  const triggerLessonCompletionEffectsRef = useRef(null);
  const lastSyncedRef = useRef({
    currentTime: 0,
    duration: 0,
    totalCovered: 0,
    totalPlayed: 0,
  });
  const latestSnapshotRef = useRef(null);
  const savedProgressBaseRef = useRef({ coveredSeconds: 0, watchedSeconds: 0 });
  const s3ProgressRef = useRef({
    lastSaveTime: 0,
    lastCurrentTime: 0,
    saveInFlight: false,
    sessionElapsed: 0,
    lastTickTime: 0,
    maxCoveredSeconds: 0,
    completedPersisted: false,
    hasTriggeredCompletionModal: false,
  });
  const dataRef = useRef(null);
  const userRef = useRef(user);
  const autoplayTimeoutRef = useRef(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    return () => {
      if (autoplayTimeoutRef.current) {
        clearTimeout(autoplayTimeoutRef.current);
        autoplayTimeoutRef.current = null;
      }
    };
  }, []);

  const resetLessonRuntimeRefs = useCallback(() => {
    clearLessonRuntimeRefs({
      autoplayTimeoutRef,
      reloadSequenceRef,
      latestSnapshotRef,
      savedProgressBaseRef,
      lastSyncedRef,
      playerRef,
      s3PlayerRef,
      s3ProgressRef,
    });
  }, []);

  // Keep routeClassId synchronized if navigation occurs (depend only on routeClassId to avoid state races)
  useEffect(() => {
    if (routeClassId && routeClassId !== activeClassIdRef.current) {
      if (latestSnapshotRef.current && dataRef.current?.purchased !== false) {
        flushSnapshotWithKeepalive(latestSnapshotRef.current, activeClassIdRef.current);
      }
      clearLessonRuntimeRefs({
        autoplayTimeoutRef,
        reloadSequenceRef,
        latestSnapshotRef,
        savedProgressBaseRef,
        lastSyncedRef,
        playerRef,
        s3PlayerRef,
        s3ProgressRef,
      });
      latestRequestedClassIdRef.current = routeClassId;
      attemptTelemetryRef.current?.cancel();
      attemptTelemetryRef.current = null;
      retryController.current?.abort();
      retryController.current = null;
      retryGuard.current = createRetryGuardState(routeClassId);
      setCourseChapters([]);
      setChapterClasses([]);
      setData(null);
      dataRef.current = null;
      setProgressState(null);
      setVideoData(null);
      setPlaybackState(PLAYBACK_STATES.SELECTED);
      setVdoPlayerError(false);
      setCurrentVideoTime(0);
      setSyncState("idle");
      setLoadError(null);
      setLoading(true);
      setActiveClassId(routeClassId);
    }
  }, [routeClassId]);

  // Flush latest progress snapshot via keepalive for both S3 and VdoCipher on pagehide/unmount
  useEffect(() => {
    const handleGlobalPageHide = () => {
      if (latestSnapshotRef.current && dataRef.current?.purchased !== false) {
        flushSnapshotWithKeepalive(latestSnapshotRef.current, activeClassIdRef.current);
      }
    };
    window.addEventListener("pagehide", handleGlobalPageHide);
    return () => {
      window.removeEventListener("pagehide", handleGlobalPageHide);
      if (latestSnapshotRef.current && dataRef.current?.purchased !== false) {
        flushSnapshotWithKeepalive(latestSnapshotRef.current, activeClassIdRef.current);
      }
    };
  }, []);

  // ══════════════════════════════════════════════════════════
  // CANONICAL IDENTIFIER RESOLUTION (/course/:chapter_id)
  // Resolves chapter context to authoritative class ID safely
  // ══════════════════════════════════════════════════════════
  useEffect(() => {
    const targetChapter = chapter_id || chapterId || chapterCode;
    if (!routeClassId && targetChapter) {
      let isMounted = true;
      clearLessonRuntimeRefs({
        autoplayTimeoutRef,
        reloadSequenceRef,
        latestSnapshotRef,
        savedProgressBaseRef,
        lastSyncedRef,
        playerRef,
        s3PlayerRef,
        s3ProgressRef,
      });
      setData(null);
      dataRef.current = null;
      setProgressState(null);
      setVideoData(null);
      setPlaybackState(PLAYBACK_STATES.SELECTED);
      setVdoPlayerError(false);
      setCurrentVideoTime(0);
      setSyncState("idle");
      setLoading(true);
      setLoadError(null);

      api
        .get(`/courses/chapter/${targetChapter}`)
        .then((res) => {
          if (!isMounted) return;
          const classes = res.data?.classes || [];
          if (classes.length > 0) {
            // Pick first uncompleted class, or fallback to first class
            const firstUncompleted = classes.find((c) => !c.completed && !c.locked) || classes[0];
            const nextId = firstUncompleted._id || firstUncompleted.id;
            latestRequestedClassIdRef.current = nextId;
            setActiveClassId(nextId);
          } else {
            setLoadError({
              message: "No lessons found in this chapter.",
              isTimeout: false,
            });
            setLoading(false);
          }
        })
        .catch((err) => {
          if (!isMounted) return;
          setLoadError(buildClassLoadError(err, "Could not load chapter workspace."));
          setLoading(false);
        });

      return () => {
        isMounted = false;
      };
    }
  }, [chapter_id, chapterId, chapterCode, routeClassId]);

  // ══════════════════════════════════════════════════════════
  // AUTHORITATIVE LOADING PIPELINE (Fixes VR-001 & VR-002)
  // Single authoritative loader with safe parallel execution
  // ══════════════════════════════════════════════════════════
  const loadWorkspace = useCallback(async (targetId) => {
    if (!targetId) return;
    latestRequestedClassIdRef.current = targetId;
    try {
      setLoading(true);
      setLoadError(null);
      setVideoData(null);
      s3ProgressRef.current.hasTriggeredCompletionModal = false;

      // 1. Authoritative Class Details
      const classRes = await api.get(`/courses/class/${targetId}`);
      if (isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) return;
      const classPayload = classRes?.data;
      if (!classPayload || typeof classPayload !== "object" || Array.isArray(classPayload)) {
        setData(null);
        dataRef.current = null;
        setProgressState(null);
        setCourseChapters([]);
        setChapterClasses([]);
        setLoadError({
          status: classRes?.status || 500,
          isInvalidPayload: true,
          message: "Received an invalid response while loading this lesson. Please try again.",
        });
        return;
      }

      const previousCourseId = dataRef.current?.course?._id;
      const courseId = classPayload.course?._id;
      if (previousCourseId && courseId && String(previousCourseId) !== String(courseId)) {
        setCourseChapters([]);
        setChapterClasses([]);
      }

      setData(classPayload);
      dataRef.current = classPayload;
      setProgressState(classPayload.progress || null);

      const chCode = classPayload.chapter?.uniqueCode;
      const videoSource = getClassVideoSource(
        classPayload.course?.type,
        classPayload.class?.videoSource
      );

      if (videoSource !== "s3") {
        attemptTelemetryRef.current?.cancel();
        const attemptTelemetry = createPlaybackTelemetry(
          classPayload.class?.playbackAvailability?.attemptId
        );
        attemptTelemetryRef.current = attemptTelemetry;
        const currentRetries =
          retryGuard.current.lesson === targetId ? retryGuard.current.count : 0;
        attemptTelemetry.record("playback_requested", currentRetries);
        attemptTelemetry.record("authorization_completed", currentRetries);
        if (
          classPayload.class?.playbackAvailability?.status &&
          classPayload.class.playbackAvailability.status !== "AVAILABLE"
        ) {
          attemptTelemetry.record("playback_failed", currentRetries);
        }
      }

      // Diagnostic: Record OTP/playbackInfo fetch metadata without logging secrets
      recordOtpStatus({
        status: classRes.status,
        hasOtp: Boolean(classPayload.class?.vdoCipher?.otp),
        hasPlaybackInfo: Boolean(classPayload.class?.vdoCipher?.playbackInfo),
        videoSource,
      });

      // 2. Parallelize Safe Background Requests (VR-002)
      const parallelRequests = [];

      // A: S3 Video Playback URL (Concurrent)
      if (videoSource === "s3") {
        parallelRequests.push(
          api
            .get(`/courses/video/${targetId}`)
            .then((vRes) => {
              if (!isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) {
                setVideoData(vRes.data);
              }
            })
            .catch((vErr) => {
              if (!isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) {
                console.warn("Failed to load S3 video stream:", vErr);
                setVideoData({ error: true });
              }
            })
        );
      }

      // B: Full Course Curriculum (All Chapters & Classes for Persistent Sidebar)
      if (courseId) {
        parallelRequests.push(
          api
            .get(`/courses/${courseId}/chapters`)
            .then((cRes) => {
              if (!isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) {
                const chaptersList = cRes.data?.course?.chapters || cRes.data?.chapters || [];
                setCourseChapters(chaptersList);
              }
            })
            .catch((cErr) => console.warn("Could not load course curriculum:", cErr))
        );
      } else {
        setCourseChapters([]);
      }

      // C: Sibling Chapter Classes (For rapid Prev/Next traversal)
      if (courseId && chCode) {
        parallelRequests.push(
          api
            .get(`/courses/${courseId}/chapters/${chCode}/classes`)
            .then((sRes) => {
              if (!isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) {
                setChapterClasses(sRes.data?.classes || []);
              }
            })
            .catch((sErr) => console.warn("Could not load sibling chapter classes:", sErr))
        );
      } else {
        setChapterClasses([]);
      }

      await Promise.allSettled(parallelRequests);
    } catch (error) {
      if (isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) return;
      setLoadError(buildClassLoadError(error, "Could not load class content. Please try again."));
    } finally {
      if (!isWorkspaceResponseStale(targetId, latestRequestedClassIdRef.current)) {
        setLoading(false);
      }
    }
  }, []);

  // Single authoritative trigger for activeClassId changes (VR-001 resolved)
  useEffect(() => {
    if (activeClassId) {
      void loadWorkspace(activeClassId);
    }
  }, [activeClassId, loadWorkspace]);

  // S3 playback URL refresh callback — return refreshed URL directly to VideoPlayer
  // without mutating videoData so in-flight pipeline rebuilds are not torn down by a src prop reset.
  const refreshPlaybackUrl = useCallback(async () => {
    if (!activeClassId) return null;
    try {
      const videoRes = await api.get(`/courses/video/${activeClassId}`);
      if (videoRes.data?.playbackUrl) {
        return videoRes.data.playbackUrl;
      }
      return null;
    } catch (err) {
      console.error("Failed to refresh playback URL:", err);
      throw err;
    }
  }, [activeClassId]);

  const canStartStream = Boolean(
    activeClassId &&
    data?.class?._id &&
    String(data.class._id) === String(activeClassId) &&
    !loadError
  );

  // ══════════════════════════════════════════════════════════
  // STREAM SECURITY & CANONICAL 25-SECOND HEARTBEAT
  // Single-device stream lock with recovery (PRESERVED 100%)
  // ══════════════════════════════════════════════════════════
  useEffect(() => {
    if (!activeClassId || !canStartStream) return;
    let heartbeatInterval = null;
    let cachedDeviceId = null;
    let cachedStopToken = null;
    let isMounted = true;
    let isRecovering = false;

    const stopHeartbeat = () => {
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
    };

    const handleStreamAccessForbidden = (err, fallbackMessage) => {
      const status = err?.response?.status;
      const resData =
        err?.response?.data && typeof err.response.data === "object"
          ? err.response.data
          : {};
      const errorMsg = resData.message || err?.message || "";
      const lowerMsg = errorMsg.toLowerCase();

      if (status === 403 && lowerMsg.includes("device")) {
        stopHeartbeat();
        toast.error("Playback restricted", "Another device may be currently watching this course.");
        if (window.history.length > 1) {
          navigate(-1);
        } else {
          setLoadError(
            buildClassLoadError(
              err,
              "Another device is currently watching this course. Please close the stream on the other device or wait 90 seconds."
            )
          );
        }
        return true;
      }

      if (
        status === 403 &&
        (resData.feeBlocked ||
          resData.isExpired ||
          lowerMsg.includes("hold") ||
          lowerMsg.includes("expired") ||
          lowerMsg.includes("fee") ||
          lowerMsg.includes("purchase") ||
          lowerMsg.includes("enrolled") ||
          lowerMsg.includes("access"))
      ) {
        stopHeartbeat();
        const streamErr = buildClassLoadError(err, fallbackMessage);
        if (!streamErr.courseId && dataRef.current?.course?._id) {
          streamErr.courseId = dataRef.current.course._id;
        }
        setLoadError(streamErr);
        return true;
      }

      return false;
    };

    const sendHeartbeat = async (devId) => {
      try {
        await api.post("/courses/heartbeat", { deviceId: devId, classId: activeClassId });
      } catch (err) {
        if (!isMounted) return;
        const status = err?.response?.status;
        const errorMsg = err?.response?.data?.message || err?.message || "";
        console.warn(`[Heartbeat] Heartbeat returned status ${status}:`, errorMsg);

        if (status === 401) {
          stopHeartbeat();
          if (isRecovering) return;
          isRecovering = true;
          console.warn("[Heartbeat] Stream expired (401). Attempting stream re-initialization...");

          try {
            const browserFingerprint = JSON.stringify(getBrowserFingerprint());
            const recoveryRes = await api.post("/courses/start-stream", {
              classId: activeClassId,
              deviceId: devId,
              browserFingerprint,
            });
            if (recoveryRes?.data?.stopToken) {
              cachedStopToken = recoveryRes.data.stopToken;
            }
            isRecovering = false;
            if (isMounted) {
              startHeartbeat(devId);
            }
          } catch (recoveryErr) {
            isRecovering = false;
            const recoveryStatus = recoveryErr?.response?.status;
            if (!handleStreamAccessForbidden(recoveryErr, "Playback not permitted.") && recoveryStatus === 401) {
              toast.error("Session expired", "Please log in again to continue.");
            }
          }
        } else if (status === 403) {
          stopHeartbeat();
          if (!handleStreamAccessForbidden(err, "Playback not permitted.")) {
            toast.error("Access Denied", errorMsg || "Playback not permitted.");
          }
        }
      }
    };

    const startHeartbeat = (devId) => {
      stopHeartbeat();
      heartbeatInterval = setInterval(() => {
        if (isMounted) {
          void sendHeartbeat(devId);
        }
      }, 25000); // Canonical 25-second heartbeat interval preserved
    };

    const initializeStream = async () => {
      try {
        const deviceId = await getDeviceId();
        cachedDeviceId = deviceId;
        const browserFingerprint = JSON.stringify(getBrowserFingerprint());
        const startRes = await api.post("/courses/start-stream", {
          classId: activeClassId,
          deviceId,
          browserFingerprint,
        });
        if (startRes?.data?.stopToken) {
          cachedStopToken = startRes.data.stopToken;
        }

        if (isMounted) {
          startHeartbeat(deviceId);
        } else if (deviceId) {
          // Released immediately if user navigated/unmounted while start-stream was in flight
          api
            .post("/courses/stop-stream", {
              deviceId,
              classId: activeClassId,
              ...(startRes?.data?.stopToken ? { stopToken: startRes.data.stopToken } : {}),
            })
            .catch(() => { });
        }
      } catch (error) {
        if (!isMounted) return;
        const status = error?.response?.status;
        console.error("[Stream] start-stream failed:", error);
        if (!handleStreamAccessForbidden(error, "Playback not permitted.") && status === 401) {
          toast.error("Session expired", "Please log in again to continue.");
        }
      }
    };

    void initializeStream();

    const stopStream = async () => {
      try {
        const deviceId = cachedDeviceId || (await getDeviceId());
        if (deviceId) {
          await api.post("/courses/stop-stream", {
            deviceId,
            classId: activeClassId,
            ...(cachedStopToken ? { stopToken: cachedStopToken } : {}),
          });
        }
      } catch (error) {
        console.warn("[Stream] stop-stream error:", error);
      }
    };

    const handleUnload = () => {
      const deviceId = cachedDeviceId;
      if (!deviceId) return;
      const baseUrl = api.defaults.baseURL || window.location.origin + "/api";
      if (navigator.sendBeacon) {
        navigator.sendBeacon(
          `${baseUrl}/courses/stop-stream`,
          new Blob(
            [
              JSON.stringify({
                deviceId,
                classId: activeClassId,
                ...(cachedStopToken ? { stopToken: cachedStopToken } : {}),
              }),
            ],
            {
              type: "application/json",
            },
          ),
        );
      }
    };

    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pagehide", handleUnload);

    return () => {
      isMounted = false;
      stopHeartbeat();
      stopStream();
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("pagehide", handleUnload);
    };
  }, [activeClassId, canStartStream, navigate, toast]);

  // ══════════════════════════════════════════════════════════
  // PROGRESS REFS SYNCHRONIZATION
  // ══════════════════════════════════════════════════════════
  useEffect(() => {
    const classIdInData = data?.class?._id || data?.class?.id;
    if (!shouldSyncProgressRefs(classIdInData, activeClassId)) {
      // Data belongs to previous lesson while new workspace request is in flight.
      // Do not corrupt newly reset refs with stale lesson data.
      return;
    }

    const initial = data?.progress?.classProgress;
    const lessonId = classIdInData || activeClassId;
    lastSyncedRef.current = {
      currentTime: initial?.lastPositionSeconds || 0,
      duration: initial?.durationSeconds || 0,
      totalCovered: initial?.coveredSeconds || 0,
      totalPlayed: initial?.watchedSeconds || 0,
    };
    savedProgressBaseRef.current = {
      coveredSeconds: initial?.coveredSeconds || 0,
      watchedSeconds: initial?.watchedSeconds || 0,
    };
    s3ProgressRef.current.maxCoveredSeconds = initial?.coveredSeconds || 0;
    s3ProgressRef.current.completedPersisted = Boolean(initial?.completed);
    latestSnapshotRef.current = initial && lessonId
      ? createProgressSnapshot({
        classId: lessonId,
        completed: Boolean(initial.completed),
        currentTimeSeconds: initial.lastPositionSeconds || 0,
        durationSeconds: initial.durationSeconds || 0,
        totalCoveredSeconds: initial.coveredSeconds || 0,
        totalPlayedSeconds: initial.watchedSeconds || 0,
      })
      : null;
    dataRef.current = data;
  }, [data, activeClassId]);

  // ══════════════════════════════════════════════════════════
  // VDOCIPHER PLAYER LIFECYCLE (Preserved with token guard & credential rebinding)
  // ══════════════════════════════════════════════════════════
  useEffect(() => {
    const classData = data?.class;
    const boundClassId = classData?._id;
    const targetIframe = mountedIframe;
    const videoSource = getClassVideoSource(
      data?.course?.type,
      classData?.videoSource
    );
    if (
      videoSource === "s3" ||
      !classData?.vdoCipher?.otp ||
      !classData?.vdoCipher?.playbackInfo ||
      !targetIframe ||
      iframeRef.current !== targetIframe ||
      !boundClassId ||
      boundClassId !== activeClassId
    ) {
      return undefined;
    }
    let cancelled = false;
    let cleanup = () => { };
    const currentRetries =
      retryGuard.current.lesson === boundClassId ? retryGuard.current.count : 0;
    const telemetry =
      attemptTelemetryRef.current ||
      createPlaybackTelemetry(classData?.playbackAvailability?.attemptId);
    attemptTelemetryRef.current = telemetry;
    telemetry.record("credentials_received", currentRetries);
    telemetry.record("player_initializing", currentRetries);
    setPlaybackState(PLAYBACK_STATES.INITIALIZING);
    let verifiedAdvancement = false;
    let lastObservedTime = null;
    let advancementTimer = null;
    let saveInFlight = false;
    let pendingSaveOptions = null;
    let completedPersisted = Boolean(
      dataRef.current?.progress?.classProgress?.completed ||
      (latestSnapshotRef.current?.classId === boundClassId && latestSnapshotRef.current?.completed)
    );

    const buildProgressSnapshot = async (completed = false) => {
      if (!verifiedAdvancement || cancelled || !playerRef.current) return null;
      const player = playerRef.current;
      const [sessionPlayedSeconds, sessionCoveredSeconds] = await Promise.all([
        player.api.getTotalPlayed(),
        player.api.getTotalCovered(),
      ]);
      const currentTimeSeconds = Number(player.video.currentTime) || 0;
      const durationSeconds = Number(player.video.duration) || 0;
      const savedBase = savedProgressBaseRef.current;
      const totalPlayedSeconds =
        savedBase.watchedSeconds + (Number(sessionPlayedSeconds) || 0);
      const totalCoveredSeconds = Math.max(
        savedBase.coveredSeconds,
        Number(sessionCoveredSeconds) || 0
      );
      const isCompleted = Boolean(completed || completedPersisted);
      const snapshot = createProgressSnapshot({
        classId: boundClassId,
        completed: isCompleted,
        currentTimeSeconds: Math.round(currentTimeSeconds),
        durationSeconds: Math.round(durationSeconds),
        totalCoveredSeconds: Math.round(totalCoveredSeconds),
        totalPlayedSeconds: Math.round(totalPlayedSeconds),
      });
      latestSnapshotRef.current = snapshot;
      return snapshot;
    };

    const persistProgress = async ({
      completed = false,
      force = false,
    } = {}) => {
      if (cancelled || !verifiedAdvancement || !playerRef.current || !boundClassId) return;
      if (dataRef.current?.purchased === false) return;

      const effectiveCompleted = Boolean(completed && !completedPersisted);
      if (completed && completedPersisted && !force) {
        return;
      }

      if (saveInFlight) {
        if (effectiveCompleted || force) {
          pendingSaveOptions = mergePendingSaveOptions(pendingSaveOptions, {
            completed: effectiveCompleted,
            force,
          });
          if (effectiveCompleted) {
            captureFinalSnapshotSync(true);
          }
        }
        return;
      }

      saveInFlight = true;
      let shouldDrainPending = false;
      try {
        const snapshot = await buildProgressSnapshot(effectiveCompleted);
        if (!snapshot || cancelled) return;
        if (
          !force &&
          !effectiveCompleted &&
          snapshot.totalPlayedSeconds <= 0 &&
          snapshot.totalCoveredSeconds <= 0 &&
          snapshot.currentTimeSeconds <= 0
        )
          return;
        const previous = lastSyncedRef.current;
        if (
          !force &&
          !effectiveCompleted &&
          snapshot.totalPlayedSeconds - previous.totalPlayed < 15 &&
          snapshot.totalCoveredSeconds - previous.totalCovered < 10 &&
          Math.abs(snapshot.currentTimeSeconds - previous.currentTime) < 15
        )
          return;

        const { targetClassId, body } = sanitizeProgressPayload(snapshot, boundClassId);
        const endpoint = resolveProgressEndpoint(targetClassId);
        if (!targetClassId || !endpoint || !body) return;

        if (targetClassId === activeClassIdRef.current) {
          setSyncState("saving");
        }

        const res = await api.post(endpoint, body);

        const wasCompletedBeforeSave = completedPersisted;
        if (res.data?.classProgress?.completed || body.completed) {
          completedPersisted = true;
        }

        if (targetClassId === activeClassIdRef.current) {
          lastSyncedRef.current = {
            currentTime: snapshot.currentTimeSeconds,
            duration: snapshot.durationSeconds,
            totalCovered: snapshot.totalCoveredSeconds,
            totalPlayed: snapshot.totalPlayedSeconds,
          };
          setProgressState(res.data);
          setSyncState("saved");

          if (!wasCompletedBeforeSave && (res.data?.classProgress?.completed || body.completed)) {
            triggerLessonCompletionEffectsRef.current?.(targetClassId);
          }
        }
      } catch (error) {
        console.warn("[VdoCipher] Progress save error:", error);
        if (boundClassId === activeClassIdRef.current) {
          setSyncState("error");
        }
      } finally {
        saveInFlight = false;
        if (!cancelled && pendingSaveOptions && boundClassId === activeClassIdRef.current) {
          if (completedPersisted && pendingSaveOptions.completed) {
            pendingSaveOptions = null;
          } else {
            shouldDrainPending = true;
          }
        }
      }

      if (shouldDrainPending) {
        const nextSave = pendingSaveOptions;
        pendingSaveOptions = null;
        await persistProgress(nextSave);
      }
    };

    const flushLatestProgress = () => {
      flushSnapshotWithKeepalive(latestSnapshotRef.current, boundClassId);
    };

    const captureFinalSnapshotSync = (forceCompleted = false) => {
      if (!verifiedAdvancement) return latestSnapshotRef.current;
      if (!playerRef.current?.video || !boundClassId) {
        if (forceCompleted && latestSnapshotRef.current && latestSnapshotRef.current.classId === boundClassId) {
          latestSnapshotRef.current = {
            ...latestSnapshotRef.current,
            completed: true,
          };
        }
        return latestSnapshotRef.current;
      }
      try {
        const player = playerRef.current;
        const currentTimeSeconds = Number(player.video.currentTime) || 0;
        const durationSeconds = Number(player.video.duration) || 0;
        const prevSnapshot = latestSnapshotRef.current;
        const savedBase = savedProgressBaseRef.current;
        const snapshot = createProgressSnapshot({
          classId: boundClassId,
          completed: Boolean(
            forceCompleted ||
            completedPersisted ||
            prevSnapshot?.completed ||
            pendingSaveOptions?.completed
          ),
          currentTimeSeconds: Math.round(currentTimeSeconds),
          durationSeconds: Math.round(durationSeconds) || prevSnapshot?.durationSeconds || 0,
          totalCoveredSeconds: Math.max(
            prevSnapshot?.totalCoveredSeconds || 0,
            savedBase.coveredSeconds || 0,
            Math.round(currentTimeSeconds)
          ),
          totalPlayedSeconds: Math.max(
            prevSnapshot?.totalPlayedSeconds || 0,
            savedBase.watchedSeconds || 0,
            Math.round(currentTimeSeconds)
          ),
        });
        latestSnapshotRef.current = snapshot;
        return snapshot;
      } catch {
        return latestSnapshotRef.current;
      }
    };

    const setupPlayer = async () => {
      let watchdogTimer = null;
      const clearWatchdog = () => {
        if (watchdogTimer) {
          window.clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
      };

      cleanup = clearWatchdog;
      try {
        // Bounded 25-second initialization watchdog:
        // Detects silent network hangs, DNS failures, or adblockers where iframe hangs without postMessage
        watchdogTimer = window.setTimeout(() => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          if (playerRef.current?.video?.readyState >= 1) return;
          console.warn("[VdoCipher] Player initialization timed out after 25s");
          telemetry.record("startup_timeout", currentRetries);
          telemetry.record("playback_failed", currentRetries);
          setSyncState("error");
          const formatted = formatVdoPlayerError({
            code: "INITIALIZATION_TIMEOUT",
            message: "Video player initialization timed out. Please check your internet connection and reload.",
          });
          setPlaybackState(PLAYBACK_STATES.FAILED);
          setVdoPlayerError(formatted);
        }, 25000);

        await loadVdoCipherApi();
        if (
          cancelled ||
          !iframeRef.current ||
          iframeRef.current !== targetIframe ||
          !window.VdoPlayer ||
          boundClassId !== activeClassIdRef.current
        ) {
          clearWatchdog();
          return;
        }
        telemetry.record("sdk_ready", currentRetries);
        const player = window.VdoPlayer.getInstance(targetIframe);
        playerRef.current = player;

        const onLoadedMetadata = () => {
          clearWatchdog();
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          const resumeAt = Number(
            dataRef.current?.progress?.classProgress?.lastPositionSeconds
          );
          if (
            Number.isFinite(resumeAt) &&
            resumeAt > 0 &&
            resumeAt < Number(player.video.duration || 0) - 3
          ) {
            player.video.currentTime = resumeAt;
          }
          void persistProgress({ force: true });
        };
        const onTimeUpdate = () => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          const observedTime = Number(player.video.currentTime);
          if (
            hasVerifiedTimeAdvancement({
              currentTime: observedTime,
              lastObservedTime,
              paused: Boolean(player.video.paused),
              seeking: Boolean(player.video.seeking),
            })
          ) {
            telemetry.record("playback_started", currentRetries);
            if (currentRetries > 0) {
              telemetry.record("playback_recovered", currentRetries);
            }
            verifiedAdvancement = true;
            setPlaybackState(PLAYBACK_STATES.PLAYING);
            clearWatchdog();
            if (advancementTimer) {
              window.clearTimeout(advancementTimer);
              advancementTimer = null;
            }
            setSyncState("watching");
          }
          if (Number.isFinite(observedTime)) {
            lastObservedTime = observedTime;
          }
          setCurrentVideoTime(player.video.currentTime || 0);
          void persistProgress();
        };
        const onPlay = () => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          lastObservedTime = Number(player.video.currentTime);
          window.clearTimeout(advancementTimer);
          advancementTimer = window.setTimeout(() => {
            if (cancelled || boundClassId !== activeClassIdRef.current || player.video.paused) return;
            if (!verifiedAdvancement) {
              telemetry.record("startup_timeout", currentRetries);
            }
            telemetry.record("playback_failed", currentRetries);
            setSyncState("error");
            setPlaybackState(PLAYBACK_STATES.FAILED);
            setVdoPlayerError({
              title: "Video temporarily unavailable",
              message: "The secure player has not started playback. Please try again shortly.",
              isRetryable: true,
            });
          }, 25000);
          void buildProgressSnapshot(false);
        };
        const onPause = () => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          window.clearTimeout(advancementTimer);
          advancementTimer = null;
          setPlaybackState((prev) =>
            prev === PLAYBACK_STATES.FAILED ? prev : PLAYBACK_STATES.PAUSED
          );
          void persistProgress({ force: true });
        };
        const onSeeked = () => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          const seekTime = Number(player.video.currentTime);
          if (Number.isFinite(seekTime)) {
            lastObservedTime = seekTime;
          }
          void persistProgress({ force: true });
        };
        const onEnded = () => {
          if (cancelled || boundClassId !== activeClassIdRef.current || !verifiedAdvancement) return;
          telemetry.record("playback_ended", currentRetries);
          setPlaybackState(PLAYBACK_STATES.ENDED);
          if (!completedPersisted) {
            void persistProgress({ completed: true, force: true });
          }
        };
        const progressInterval = window.setInterval(async () => {
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          const token = storage.getAccessToken();
          if (token) {
            try {
              const payload = decodeJwtPayload(token);
              if (payload?.exp && payload.exp * 1000 - Date.now() < 60000) {
                await getRefreshedToken().catch(() => { });
              }
            } catch {
              // Ignore JWT decode errors
            }
          }
          void persistProgress({ force: true });
        }, 15000);

        const onPageHide = () => {
          flushLatestProgress();
        };

        const onVisibilityChange = () => {
          if (document.visibilityState === "hidden") {
            void persistProgress({ force: true });
          }
        };

        player.video.addEventListener("loadedmetadata", onLoadedMetadata);
        player.video.addEventListener("play", onPlay);
        player.video.addEventListener("timeupdate", onTimeUpdate);
        player.video.addEventListener("pause", onPause);
        player.video.addEventListener("seeked", onSeeked);
        player.video.addEventListener("ended", onEnded);

        const handlePlayerError = (err) => {
          clearWatchdog();
          window.clearTimeout(advancementTimer);
          advancementTimer = null;
          if (cancelled || boundClassId !== activeClassIdRef.current) return;
          recordVdoError(err);
          telemetry.record("playback_failed", currentRetries);
          console.warn("[Playback] Player error");
          const formatted = formatVdoPlayerError({ code: "PLAYER_UNAVAILABLE", message: "The secure video player is temporarily unavailable." });
          setSyncState("error");
          setPlaybackState(PLAYBACK_STATES.FAILED);
          setVdoPlayerError(formatted);
        };

        const handlePostMessage = (event) => {
          if (isTrustedVdoCipherOrigin(event?.origin)) {
            try {
              const payload = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
              if (!payload || typeof payload !== "object") return;

              // Provider error interception: clear watchdog and surface error
              if (payload.event === "error" || payload.type === "error" || payload.error) {
                clearWatchdog();
                window.clearTimeout(advancementTimer);
                advancementTimer = null;
                if (cancelled || boundClassId !== activeClassIdRef.current) return;
                recordVdoError(payload);
                telemetry.record("playback_failed", currentRetries);
                console.warn("[Playback] Player message error");
                const formatted = formatVdoPlayerError({ code: "PLAYER_UNAVAILABLE", message: "The secure video player is temporarily unavailable." });
                setSyncState("error");
                setPlaybackState(PLAYBACK_STATES.FAILED);
                setVdoPlayerError(formatted);
              }
              // Note: Readiness cancellation is strictly handled via verified player.video
              // listeners (loadedmetadata, play, timeupdate). Raw postMessages do NOT clear watchdog.
            } catch { }
          }
        };

        player.video.addEventListener("error", handlePlayerError);
        if (player.api && typeof player.api.addEventListener === "function") {
          try {
            player.api.addEventListener("error", handlePlayerError);
          } catch { }
        }
        window.addEventListener("message", handlePostMessage);
        window.addEventListener("pagehide", onPageHide);
        document.addEventListener("visibilitychange", onVisibilityChange);

        cleanup = () => {
          clearWatchdog();
          window.clearInterval(progressInterval);
          player.video.removeEventListener("loadedmetadata", onLoadedMetadata);
          player.video.removeEventListener("play", onPlay);
          player.video.removeEventListener("timeupdate", onTimeUpdate);
          player.video.removeEventListener("pause", onPause);
          player.video.removeEventListener("seeked", onSeeked);
          player.video.removeEventListener("ended", onEnded);
          player.video.removeEventListener("error", handlePlayerError);
          if (player.api && typeof player.api.removeEventListener === "function") {
            try {
              player.api.removeEventListener("error", handlePlayerError);
            } catch { }
          }
          window.removeEventListener("message", handlePostMessage);
          window.removeEventListener("pagehide", onPageHide);
          document.removeEventListener("visibilitychange", onVisibilityChange);
        };
      } catch (error) {
        clearWatchdog();
        if (cancelled || boundClassId !== activeClassIdRef.current) return;
        console.warn("[Playback] SDK setup failed");
        telemetry.record("playback_failed", currentRetries);
        setSyncState("error");
        setPlaybackState(PLAYBACK_STATES.FAILED);
        const formatted = formatVdoPlayerError({
          code: "SDK_LOAD_FAILED",
          message: "The secure video player could not be loaded. Please try again shortly.",
        });
        setVdoPlayerError(formatted);
      }
    };

    void setupPlayer();
    return () => {
      cancelled = true;
      telemetry.cancel();
      window.clearTimeout(advancementTimer);
      captureFinalSnapshotSync(Boolean(pendingSaveOptions?.completed));
      pendingSaveOptions = null;
      cleanup();
      flushLatestProgress();
      playerRef.current = null;
    };
  }, [activeClassId, data?.class?._id, data?.class?.vdoCipher?.otp, data?.class?.vdoCipher?.playbackInfo, vdoReloadCount, mountedIframe]);

  useEffect(() => {
    const classIdInData = data?.class?._id || data?.class?.id;
    if (!classIdInData || !activeClassId || String(classIdInData) !== String(activeClassId)) {
      return;
    }
    const availability = data?.class?.playbackAvailability;
    if (availability && availability.status !== "AVAILABLE") {
      setPlaybackState(PLAYBACK_STATES.FAILED);
      setSyncState("error");
      setVdoPlayerError({
        title: "Video temporarily unavailable",
        message: "We're having trouble connecting to the secure video player. Please try again shortly.",
        isRetryable: availability.status !== "MISSING_CONFIGURATION",
      });
    }
  }, [activeClassId, data?.class?._id, data?.class?.id, data?.class?.playbackAvailability]);

  const retryController = useRef(null);
  useEffect(() => () => {
    retryController.current?.abort();
  }, [activeClassId]);
  const [retryUi, setRetryUi] = useState({ pending: false, remaining: 3, seconds: 0, exhausted: false });
  const retryGuard = useRef(createRetryGuardState(null));
  useEffect(() => {
    const update = () => {
      const next = getRetryUiSnapshot(retryGuard.current, activeClassId);
      setRetryUi((prev) =>
        prev.pending === next.pending &&
        prev.remaining === next.remaining &&
        prev.seconds === next.seconds &&
        prev.exhausted === next.exhausted
          ? prev
          : next
      );
    };
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [activeClassId]);
  // VdoCipher reload handler with request sequencing
  const handleVdoReload = useCallback(async () => {
    if (!activeClassId) return;
    const attempt = beginRetryAttempt(retryGuard.current, activeClassId);
    retryGuard.current = attempt.guard;
    if (!attempt.started) return;
    setPlaybackState(PLAYBACK_STATES.RETRYING);
    setRetryUi(attempt.ui);
    attemptTelemetryRef.current?.record("retry_requested", attempt.attemptNumber);
    const controller = new AbortController();
    retryController.current = controller;
    const requestedLessonId = activeClassId;
    const currentSeq = ++reloadSequenceRef.current;

    try {
      await api.post("/courses/start-stream", {
        classId: requestedLessonId,
        deviceId: await getDeviceId(),
        browserFingerprint: JSON.stringify(getBrowserFingerprint()),
      }, { signal: controller.signal });
      const res = await api.get(`/courses/class/${requestedLessonId}`, { signal: controller.signal });
      if (
        controller.signal.aborted || isReloadRequestSuperseded(
          currentSeq,
          reloadSequenceRef.current,
          requestedLessonId,
          latestRequestedClassIdRef.current
        )
      ) {
        return;
      }
      attemptTelemetryRef.current?.record("retry_completed", attempt.attemptNumber);
      const nextAvailability = res.data?.class?.playbackAvailability;
      attemptTelemetryRef.current?.cancel();
      const nextTelemetry = createPlaybackTelemetry(nextAvailability?.attemptId);
      attemptTelemetryRef.current = nextTelemetry;
      nextTelemetry.record("playback_requested", attempt.attemptNumber);
      nextTelemetry.record("authorization_completed", attempt.attemptNumber);
      if (nextAvailability && nextAvailability.status !== "AVAILABLE") {
        nextTelemetry.record("playback_failed", attempt.attemptNumber);
        setPlaybackState(PLAYBACK_STATES.FAILED);
        setSyncState("error");
      } else {
        setVdoPlayerError(false);
        setSyncState("idle");
        setPlaybackState(PLAYBACK_STATES.INITIALIZING);
      }
      setVdoReloadCount((c) => c + 1);
      setData(res.data);
      setProgressState(res.data.progress || null);
    } catch (err) {
      if (
        controller.signal.aborted || isReloadRequestSuperseded(
          currentSeq,
          reloadSequenceRef.current,
          requestedLessonId,
          latestRequestedClassIdRef.current
        )
      ) {
        return;
      }
      console.warn("[Playback] Credential reload failed");
      attemptTelemetryRef.current?.record("playback_failed", attempt.attemptNumber);
      setSyncState("error");
      setPlaybackState(PLAYBACK_STATES.FAILED);
      const status = err?.response?.status;
      setVdoPlayerError({
        title: status === 403 ? "Playback Restricted" : status === 401 ? "Session Expired" : "Playback Reload Failed",
        message: status === 403
          ? "Playback access is currently restricted for this session or device."
          : status === 401
          ? "Your login session has expired. Please sign in again to continue."
          : "Could not reload the video stream credentials. Please check your connection and retry.",
        isRetryable: status !== 403 && status !== 401,
      });
      toast.error("Reload failed", "Could not reload the video. Please try again.");
    } finally {
      if (retryController.current === controller) {
        retryController.current = null;
      }
      finishRetryAttempt(retryGuard.current, requestedLessonId, attempt.attemptNumber);
      setRetryUi(getRetryUiSnapshot(retryGuard.current, activeClassIdRef.current));
    }
  }, [activeClassId, toast]);

  // ══════════════════════════════════════════════════════════
  // DERIVED PROGRESS & COMPLETION METRICS
  // Memoized before hooks to eliminate Temporal Dead Zone (TDZ)
  // ══════════════════════════════════════════════════════════
  const classProgress = useMemo(
    () => progressState?.classProgress || data?.progress?.classProgress || null,
    [progressState?.classProgress, data?.progress?.classProgress]
  );
  const classProgressPercent = useMemo(
    () => Math.min(100, Math.max(0, Math.round(classProgress?.progressPercent || 0))),
    [classProgress?.progressPercent]
  );
  const isClassCompleted = useMemo(
    () => Boolean(classProgress?.completed) || classProgressPercent >= 90,
    [classProgress?.completed, classProgressPercent]
  );

  // ══════════════════════════════════════════════════════════
  // UNIFIED AUTHORITATIVE CURRICULUM MODEL (Single Source of Truth)
  // ══════════════════════════════════════════════════════════
  const unifiedCurriculum = useCourseCurriculum({
    course: data?.course,
    rawChapters: courseChapters,
    activeClassId,
    activeChapterClasses: chapterClasses,
    activeClassProgress: classProgress,
    purchased: data?.purchased,
  });

  // Memoized after unifiedCurriculum so totalClasses override never hits TDZ
  const curriculumTotalClasses = unifiedCurriculum?.overallProgress?.totalClasses || 0;
  const learningProgress = useMemo(() => {
    const base = progressState?.learningProgress || data?.progress?.learningProgress || null;
    if (courseChapters.length > 0 && curriculumTotalClasses > 0) {
      return {
        ...(base || {}),
        totalClasses: curriculumTotalClasses,
      };
    }
    return base;
  }, [
    progressState?.learningProgress,
    data?.progress?.learningProgress,
    courseChapters.length,
    curriculumTotalClasses,
  ]);

  const unifiedCurriculumRef = useRef(unifiedCurriculum);
  useEffect(() => {
    unifiedCurriculumRef.current = unifiedCurriculum;
  }, [unifiedCurriculum]);

  const {
    prevLesson,
    nextLesson,
    nextChapter,
    isLastLessonInChapter,
    isLastLessonInCourse,
  } = unifiedCurriculum || {};

  // Switch to selected lesson seamlessly with progress flush and state reset
  const handleSelectLesson = useCallback((lesson) => {
    if (!lesson) return;
    if (lesson.locked || lesson.isLocked) {
      toast.error("Lesson Locked", "Please complete preceding lessons to unlock this session.");
      return;
    }
    const targetId = lesson._id || lesson.id;
    if (targetId && targetId !== activeClassId) {
      // 0. Ensure previous native video player is closed before transitioning
      try {
        window.ReactNativeWebView?.postMessage?.(
          JSON.stringify({ type: 'CLOSE_VDOCIPHER_NATIVE' })
        );
      } catch {
        // Ignore
      }

      // 1. Flush/save current lesson progress snapshot if dirty (skip unpurchased free-preview lessons)
      const snapshotToFlush = latestSnapshotRef.current;
      const lessonToFlush = snapshotToFlush?.classId || activeClassId;
      if (snapshotToFlush && lessonToFlush && dataRef.current?.purchased !== false) {
        const { targetClassId, body } = sanitizeProgressPayload(snapshotToFlush, lessonToFlush);
        const endpoint = resolveProgressEndpoint(targetClassId);
        if (endpoint && body) {
          api.post(endpoint, body).catch(() => { });
        }
      }

      // 2. Reset lesson-specific refs and UI state for the transition
      resetLessonRuntimeRefs();
      attemptTelemetryRef.current?.cancel();
      attemptTelemetryRef.current = null;
      retryController.current?.abort();
      retryController.current = null;
      retryGuard.current = createRetryGuardState(targetId);

      if (
        lesson.chapterCode &&
        dataRef.current?.chapter?.uniqueCode &&
        lesson.chapterCode !== dataRef.current.chapter.uniqueCode
      ) {
        setChapterClasses([]);
      }

      setData(null);
      dataRef.current = null;
      setProgressState(null);
      setVideoData(null);
      setCurrentVideoTime(0);
      setPlaybackState(PLAYBACK_STATES.SELECTED);
      setVdoPlayerError(false);
      setSyncState("idle");
      setCurriculumOpen(false);

      latestRequestedClassIdRef.current = targetId;
      setActiveClassId(targetId);
      navigate(`/courses/class/${targetId}`);
    }
  }, [activeClassId, navigate, toast]);

  // ══════════════════════════════════════════════════════════
  // S3 HLS & NATIVE PROGRESS & VIDEO COMPLETION
  // Double-save race guarded, seek-jump filtered, throttled state updates
  // ══════════════════════════════════════════════════════════
  const handleS3ProgressUpdateRef = useRef(null);
  const handleS3ProgressUpdate = useCallback(
    ({ currentTime, duration, completed: isExplicitlyCompleted, classId: eventClassId }) => {
      const targetClassId = eventClassId || dataRef.current?.class?._id || activeClassIdRef.current;
      if (!targetClassId) return;

      const s3State = s3ProgressRef.current;
      const now = Date.now();

      const effectiveCurrentTime =
        typeof currentTime === "number" && !isNaN(currentTime)
          ? currentTime
          : s3State.lastCurrentTime || 0;
      if (targetClassId === activeClassIdRef.current) {
        setCurrentVideoTime(effectiveCurrentTime);
      }

      const effectiveDuration =
        typeof duration === "number" && duration > 0
          ? duration
          : s3State.duration || 0;
      if (effectiveDuration > 0) {
        s3State.duration = effectiveDuration;
      }

      // Compute actual playback coverage and anti-false-completion metrics
      const progressMetrics = calculatePlaybackProgress({
        currentTime: effectiveCurrentTime,
        previousCurrentTime: s3State.lastCurrentTime,
        durationSeconds: effectiveDuration,
        sessionElapsed: s3State.sessionElapsed,
        lastTickTime: s3State.lastTickTime,
        now,
        maxCoveredSeconds: s3State.maxCoveredSeconds,
      });

      s3State.sessionElapsed = progressMetrics.sessionElapsed;
      s3State.maxCoveredSeconds = progressMetrics.maxCoveredSeconds;
      s3State.lastTickTime = now;

      const isEnding =
        isExplicitlyCompleted ||
        progressMetrics.isLegitimateCompletion ||
        (effectiveDuration > 0 &&
          effectiveCurrentTime >= effectiveDuration - 2 &&
          s3State.maxCoveredSeconds >= effectiveDuration * 0.85);

      const savedBase = savedProgressBaseRef.current;
      const liveSnapshot = createProgressSnapshot({
        classId: targetClassId,
        completed: isEnding,
        currentTimeSeconds: Math.round(effectiveCurrentTime),
        durationSeconds: Math.round(effectiveDuration),
        totalCoveredSeconds: Math.round(
          Math.max(s3State.maxCoveredSeconds, savedBase.coveredSeconds || 0)
        ),
        totalPlayedSeconds: Math.round(
          (savedBase.watchedSeconds || 0) + s3State.sessionElapsed
        ),
      });
      if (dataRef.current?.purchased === false) {
        liveSnapshot.isFreePreview = true;
      }
      if (targetClassId === activeClassIdRef.current) {
        latestSnapshotRef.current = liveSnapshot;
      }

      if (dataRef.current?.purchased === false) {
        s3State.lastCurrentTime = effectiveCurrentTime;
        if (isEnding && !s3State.hasTriggeredCompletionModal) {
          s3State.hasTriggeredCompletionModal = true;
          triggerLessonCompletionEffectsRef.current?.();
        }
        return;
      }

      const shouldSave = now - s3State.lastSaveTime > 15000 || isEnding;
      if (isEnding && s3State.lastCurrentTime === effectiveCurrentTime && !isExplicitlyCompleted) {
        s3State.lastCurrentTime = effectiveCurrentTime;
        return;
      }
      if (!shouldSave || s3State.saveInFlight) {
        if (
          s3State.saveInFlight &&
          isEnding &&
          !s3State.hasTriggeredCompletionModal &&
          !s3State.completedPersisted
        ) {
          s3State.pendingCompletion = {
            currentTime: effectiveCurrentTime,
            duration: effectiveDuration,
            completed: true,
            classId: targetClassId,
          };
        }
        s3State.lastCurrentTime = effectiveCurrentTime;
        return;
      }

      s3State.lastSaveTime = now;
      s3State.lastCurrentTime = effectiveCurrentTime;
      s3State.saveInFlight = true;

      const snapshot = liveSnapshot;

      if (targetClassId === activeClassIdRef.current) {
        setSyncState("saving");
      }

      const { targetClassId: sendClassId, body } = sanitizeProgressPayload(snapshot, targetClassId);
      const endpoint = resolveProgressEndpoint(sendClassId);
      if (!endpoint || !body) {
        s3State.saveInFlight = false;
        return;
      }

      api
        .post(endpoint, body)
        .then((res) => {
          const wasCompletedBeforeSave = Boolean(s3State.completedPersisted);
          if (res.data?.classProgress?.completed || body.completed) {
            s3State.completedPersisted = true;
          }
          if (sendClassId === activeClassIdRef.current) {
            setProgressState(res.data);
            setSyncState("saved");

            // Chapter Completion & Autoplay Trigger (only on first completion, matching VdoCipher)
            if (
              !wasCompletedBeforeSave &&
              (res.data?.classProgress?.completed || body.completed) &&
              !s3State.hasTriggeredCompletionModal
            ) {
              s3State.hasTriggeredCompletionModal = true;
              triggerLessonCompletionEffectsRef.current?.();
            }
          }
        })
        .catch(async (err) => {
          if (sendClassId !== activeClassIdRef.current) return;
          if (err?.response?.status === 400 && isEnding) {
            // Preserve last position even if strict >=80% coverage rejects premature completion flag
            try {
              const fallbackRes = await api.post(endpoint, { ...body, completed: false });
              setProgressState(fallbackRes.data);
              setSyncState("saved");
              return;
            } catch {
              // Fall through to sync error state
            }
          }
          setSyncState("error");
        })
        .finally(() => {
          s3State.saveInFlight = false;
          const queued = s3State.pendingCompletion;
          if (queued && queued.classId === activeClassIdRef.current) {
            s3State.pendingCompletion = null;
            handleS3ProgressUpdateRef.current?.(queued);
          }
        });
    },
    []
  );

  useEffect(() => {
    handleS3ProgressUpdateRef.current = handleS3ProgressUpdate;
  }, [handleS3ProgressUpdate]);

  const triggerLessonCompletionEffects = useCallback(() => {
    const currentCurriculum = unifiedCurriculumRef.current;
    const isLast = currentCurriculum?.isLastLessonInChapter;
    const nextOne = currentCurriculum?.nextLesson;

    if (isLast) {
      setChapterCompleteModalOpen(true);
    } else if (autoPlayNext && nextOne && nextOne.id && !nextOne.locked && !nextOne.isLocked) {
      toast.info("Autoplay", `Loading next lesson: ${nextOne.title}`);
      if (autoplayTimeoutRef.current) {
        clearTimeout(autoplayTimeoutRef.current);
      }
      autoplayTimeoutRef.current = setTimeout(() => {
        autoplayTimeoutRef.current = null;
        handleSelectLesson(nextOne);
      }, 1500);
    }
  }, [autoPlayNext, handleSelectLesson, toast]);

  useEffect(() => {
    triggerLessonCompletionEffectsRef.current = triggerLessonCompletionEffects;
  }, [triggerLessonCompletionEffects]);

  // Cross-platform video seek handler (Native VdoCipher App + Web Iframe + S3 VideoPlayer)
  const handleSeek = useCallback(
    (seconds) => {
      const targetSeconds = Math.max(0, Number(seconds) || 0);
      setCurrentVideoTime(targetSeconds);

      // 1. Post to native app bridge if running in Zeitnah iOS/Android app
      if (isZeitnahNativeApp()) {
        try {
          window.ReactNativeWebView?.postMessage?.(
            JSON.stringify({
              type: "SEEK_VDOCIPHER_NATIVE",
              payload: {
                timeSeconds: targetSeconds,
                timeMs: Math.round(targetSeconds * 1000),
              },
            })
          );
        } catch (err) {
          console.warn("[ClassView] Native seek error:", err);
        }
      }

      // 2. Seek S3 HTML5/HLS VideoPlayer, web VdoPlayer, or VdoCipher iframe
      if (s3PlayerRef.current?.seekTo) {
        try {
          s3PlayerRef.current.seekTo(targetSeconds, { shouldPlay: true });
        } catch (err) {
          console.warn("[ClassView] S3 player seek error:", err);
        }
      } else if (playerRef.current?.video) {
        try {
          playerRef.current.video.currentTime = targetSeconds;
        } catch (err) {
          console.warn("[ClassView] Web video seek error:", err);
        }
      } else if (iframeRef.current?.contentWindow) {
        try {
          iframeRef.current.contentWindow.postMessage(
            JSON.stringify({ event: "seek", value: targetSeconds }),
            "https://player.vdocipher.com"
          );
        } catch (err) {
          console.warn("[ClassView] Iframe seek error:", err);
        }
      }
    },
    [iframeRef]
  );

  // Chapter completion transition (Unified cross-chapter support)
  const handleContinueToNextChapter = () => {
    setChapterCompleteModalOpen(false);
    if (nextLesson && nextLesson.id && !nextLesson.locked && !nextLesson.isLocked) {
      handleSelectLesson(nextLesson);
      return;
    }
    if (!nextChapter) return;
    if (nextChapter.locked) {
      toast.error("Chapter Locked", "Please complete prior curriculum modules to unlock.");
      return;
    }
    const nextChapterLessons = nextChapter.lessons || nextChapter.classes || [];
    if (nextChapterLessons.length > 0) {
      const firstLesson = nextChapterLessons[0];
      handleSelectLesson(firstLesson);
    } else {
      navigate(`/courses/${data?.course?._id}/chapters`);
    }
  };

  // Keyboard shortcut listener (A11Y-002)
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsModalOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setCurriculumOpen(false);
        setPreviewResource(null);
        setChapterCompleteModalOpen(false);
        setShortcutsModalOpen(false);
        setIssueModalOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Issue report submission
  const handleSubmitIssue = async (e) => {
    e.preventDefault();
    if (!issueDescription.trim() || !activeClassId) return;
    try {
      setSubmittingIssue(true);
      const buffer = getErrorBuffer();
      const sanitizedNetworkErrors = (buffer.networkErrors || []).slice(-20).map((entry) => ({
        method: String(entry?.method || "GET"),
        url: String(entry?.url || ""),
        ...(typeof entry?.status === "number" ? { status: entry.status } : {}),
        message: String(entry?.message || "Request failed"),
        timestamp: String(entry?.timestamp || new Date().toISOString()),
      }));
      await api.post("/troubleshoot/report", {
        source: "troubleshoot_user_report",
        title: `[Playback Issue] ${data?.class?.title || "Class"}`.slice(0, 200),
        description: `${issueDescription.trim()} (ClassId: ${activeClassId}, Course: ${data?.course?.name})`.slice(0, 2000),
        severity: "medium",
        pageUrl: window.location.href,
        consoleErrors: (buffer.consoleErrors || []).slice(-30),
        networkErrors: sanitizedNetworkErrors,
        unhandledErrors: (buffer.unhandledErrors || []).slice(-20),
        browserInfo: getBrowserInfo(),
      });
      toast.success("Report received", "Thank you. Our technical operations team has been notified.");
      setIssueModalOpen(false);
      setIssueDescription("");
    } catch (err) {
      console.error("Failed to submit issue report:", err);
      toast.error("Submission failed", "Could not send report. Please try again.");
    } finally {
      setSubmittingIssue(false);
    }
  };

  // ══════════════════════════════════════════════════════════
  // RENDER STATES (Loading Skeleton & Premium Error States)
  // ══════════════════════════════════════════════════════════
  if (loading) {
    return (
      <div className="min-h-screen bg-bg-base text-text-primary flex flex-col selection:bg-brand-mint/30 selection:text-text-primary pb-20">
        {/* Top Header Skeleton */}
        <header className="sticky top-0 z-30 w-full bg-bg-base/95 backdrop-blur-xl border-b border-border">
          <div className="max-w-[1680px] mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-surface-elevated shimmer" />
              <div className="h-4 w-36 sm:w-56 rounded-lg bg-surface-elevated shimmer" />
            </div>
            <div className="flex items-center gap-3">
              <div className="h-7 w-20 rounded-full bg-surface-elevated shimmer" />
              <div className="hidden md:block h-7 w-24 rounded-xl bg-surface-elevated shimmer" />
              <div className="xl:hidden h-9 w-28 rounded-xl bg-surface-elevated shimmer" />
            </div>
          </div>
        </header>

        {/* Studio Body Skeleton */}
        <div className="flex-1 max-w-[1680px] w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <div className="xl:col-span-8 space-y-6">
              {/* 16:9 Cinematic Video Player Shimmer (Intentional dark video stage) */}
              <div className="relative aspect-video w-full rounded-2xl sm:rounded-3xl bg-neutral-950 border border-border overflow-hidden shadow-2xl flex items-center justify-center">
                <div className="absolute inset-0 shimmer" />
                <div className="relative z-10 flex flex-col items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center">
                    <Loader2 className="w-5 h-5 text-brand-mint animate-spin" />
                  </div>
                  <span className="text-xs font-mono font-medium text-white/50 tracking-wider">
                    Preparing studio workspace...
                  </span>
                </div>
              </div>

              {/* Lesson Nav Skeleton */}
              <div className="h-28 w-full rounded-2xl sm:rounded-3xl bg-surface-card border border-border p-4 shimmer" />

              {/* Tabs Skeleton */}
              <div className="space-y-4">
                <div className="h-10 w-80 rounded-xl bg-surface-elevated shimmer" />
                <div className="h-44 w-full rounded-2xl bg-surface-card border border-border p-6 shimmer" />
              </div>
            </div>

            {/* Persistent Sidebar Skeleton on Desktop */}
            <div className="hidden xl:block xl:col-span-4 sticky top-20">
              <div className="h-[calc(100vh-6.5rem)] rounded-3xl bg-surface-card border border-border p-5 space-y-4 shimmer overflow-hidden">
                <div className="h-5 w-32 rounded-lg bg-surface-elevated" />
                <div className="h-4 w-48 rounded-lg bg-surface-elevated/70" />
                <div className="h-2 w-full rounded-full bg-surface-elevated mt-4" />
                <div className="pt-4 space-y-3">
                  <div className="h-16 rounded-2xl bg-surface-elevated/50" />
                  <div className="h-16 rounded-2xl bg-surface-elevated/50" />
                  <div className="h-16 rounded-2xl bg-surface-elevated/50" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    const targetCourseId = loadError.courseId || data?.course?._id;
    const isAccessDenied = loadError.isAccessDenied || loadError.status === 403;
    const isNotFound = loadError.isNotFound || loadError.status === 404;
    const isAuthError = Boolean(loadError.isAuthError || loadError.status === 401);
    const isCancelled = Boolean(loadError.isCancelled);
    const holdInfo =
      isAccessDenied && (loadError.feeBlocked || loadError.isExpired)
        ? getCourseAccessHoldInfo(loadError)
        : null;

    return (
      <div className="min-h-screen bg-bg-base text-text-primary flex flex-col">
        <ClassroomRecoveryCard
          title={
            isAccessDenied
              ? holdInfo
                ? holdInfo.title
                : /device/i.test(loadError.message || "")
                  ? "Playback Active on Another Device"
                  : "Course Enrollment Required"
              : isAuthError
                ? "Session Expired"
                : isNotFound
                  ? "Lesson Not Found"
                  : loadError.isTimeout
                    ? "Connection Timed Out"
                    : isCancelled
                      ? "Lesson Load Interrupted"
                      : "Something interrupted your lesson"
          }
          message={
            holdInfo
              ? `${holdInfo.reason}${holdInfo.dateNote ? ` (${holdInfo.dateNote})` : ""}`
              : loadError.accessReason ||
              loadError.message ||
              "We couldn't load this learning session. Please check your network connection and retry."
          }
          isTimeout={loadError.isTimeout}
          isAccessDenied={isAccessDenied}
          isAuthError={isAuthError}
          retryLabel={isAuthError ? "Sign In" : undefined}
          onRetry={
            isAccessDenied || isNotFound
              ? undefined
              : isAuthError
                ? () => navigate("/login")
                : () => activeClassId && loadWorkspace(activeClassId)
          }
          onBack={() =>
            navigate(targetCourseId ? `/courses/${targetCourseId}/chapters` : "/courses")
          }
          backLabel={targetCourseId ? "Course Syllabus" : "Back to Courses"}
          onReport={
            isAccessDenied || isNotFound || isAuthError
              ? undefined
              : () => setIssueModalOpen(true)
          }
        />
      </div>
    );
  }

  if (!data || !data.class) {
    return (
      <div className="min-h-screen bg-bg-base text-text-primary flex flex-col">
        <ClassroomRecoveryCard
          title="Lesson Not Found"
          message="The requested lesson is unavailable or may have been updated. Return to the course syllabus to continue learning."
          onBack={() => navigate(data?.course?._id ? `/courses/${data.course._id}/chapters` : "/courses")}
        />
      </div>
    );
  }

  const { chapter = {}, class: cls = {}, course = {} } = data || {};
  const resolvedSource = getClassVideoSource(course?.type, cls?.videoSource);
  const isS3Video = resolvedSource === "s3";
  const videoUrl = cls?.vdoCipher
    ? getVdoCipherEmbedUrl(cls.vdoCipher)
    : resolvedSource === "bunny" && cls?.videoId
      ? getBunnyEmbedUrl(cls.videoId)
      : "";

  return (
    <div className="min-h-screen bg-bg-base text-text-primary flex flex-col selection:bg-brand-mint/30 selection:text-text-primary">
      {/* ══════════════════════════════════════════════════════════
          1. COMPACT LEARNING HEADER
          Responsive breadcrumbs, sync status, curriculum toggle
          ══════════════════════════════════════════════════════════ */}
      <LearningHeader
        playbackState={
          resolvedSource === "s3"
            ? null
            : playbackState === PLAYBACK_STATES.RETRYING
            ? PLAYBACK_STATES.RETRYING
            : vdoPlayerError
            ? PLAYBACK_STATES.FAILED
            : playbackState
        }
        course={course}
        chapter={chapter}
        currentClass={cls}
        learningProgress={learningProgress}
        syncState={syncState}
        isClassCompleted={isClassCompleted}
        onOpenCurriculum={() => setCurriculumOpen((prev) => !prev)}
        onOpenIssueModal={() => setIssueModalOpen(true)}
        onOpenShortcuts={() => setShortcutsModalOpen(true)}
      />

      {/* ══════════════════════════════════════════════════════════
          2. MAIN LEARNING STUDIO VIEWPORT
          Desktop: 2 Columns (Main Studio + Persistent Curriculum)
          Mobile/Tablet: 1 Column + Bottom Drawer
          ══════════════════════════════════════════════════════════ */}
      <div className="flex-1 max-w-[1680px] w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6">
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* ── LEFT / MAIN STAGE (Player + Workspace Tabs + Navigation) ── */}
          <div className="xl:col-span-8 space-y-6">
            {/* Cinematic Video Player Stage */}
            <VideoStage
              retryUi={retryUi}
              onReportIssue={() => setIssueModalOpen(true)}
              isS3Video={isS3Video}
              videoData={videoData}
              videoUrl={videoUrl}
              vdoCipher={cls?.vdoCipher}
              classId={cls?._id || activeClassId}
              classTitle={cls.title}
              classProgress={classProgress}
              isClassCompleted={isClassCompleted}
              classProgressPercent={classProgressPercent}
              user={user}
              iframeRef={iframeRef}
              onIframeMount={handleIframeMount}
              vdoPlayerError={vdoPlayerError}
              coverImage={cls?.coverImage || course?.coverImage}
              onVdoReload={handleVdoReload}
              onRefreshPlaybackUrl={refreshPlaybackUrl}
              onProgressUpdate={handleS3ProgressUpdate}
              onVideoEnded={() => {
                const dur = s3ProgressRef.current?.duration || currentVideoTime || 0;
                handleS3ProgressUpdate({
                  currentTime: dur,
                  duration: dur,
                  completed: true,
                  classId: cls?._id || activeClassId,
                });
              }}
              s3PlayerRef={s3PlayerRef}
              isOverlayOpen={Boolean(
                curriculumOpen ||
                chapterCompleteModalOpen ||
                shortcutsModalOpen ||
                issueModalOpen ||
                previewResource
              )}
            />

            {/* Editorial Lesson Title & Identity Banner */}
            <div className="rounded-2xl sm:rounded-3xl border border-border bg-surface-card backdrop-blur-md p-5 sm:p-7 space-y-3 relative overflow-hidden">
              <div className="absolute top-0 right-0 w-80 h-32 bg-brand-mint/[0.03] rounded-full blur-3xl pointer-events-none" />
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                <span className="text-brand-mint font-mono">{chapter?.title || 'Course Module'}</span>
                {cls.duration && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-border" />
                    <span className="flex items-center gap-1 font-mono">
                      <Clock className="w-3 h-3 text-text-muted" />
                      {formatDuration(cls.duration)}
                    </span>
                  </>
                )}
                {isClassCompleted ? (
                  <>
                    <span className="w-1 h-1 rounded-full bg-border" />
                    <span className="text-emerald-400 font-bold flex items-center gap-1">
                      <Sparkles className="w-3 h-3" />
                      Completed
                    </span>
                  </>
                ) : classProgressPercent > 0 ? (
                  <>
                    <span className="w-1 h-1 rounded-full bg-border" />
                    <span className="text-brand-yellow font-mono font-medium">
                      {classProgressPercent}% watched
                    </span>
                  </>
                ) : null}
              </div>

              <h1 className="font-heading font-extrabold text-xl sm:text-2xl md:text-3xl text-text-primary tracking-tight leading-tight">
                {cls.title || 'Untitled Lesson'}
              </h1>
            </div>

            {/* Lesson Navigation (Previous / Next Up / Chapter Transition) */}
            <LessonNavigation
              prevLesson={prevLesson}
              nextLesson={nextLesson}
              nextChapter={nextChapter}
              isLastLessonInChapter={isLastLessonInChapter}
              isLastLessonInCourse={isLastLessonInCourse}
              autoPlayNext={autoPlayNext}
              onToggleAutoPlay={handleToggleAutoPlay}
              onNavigateLesson={handleSelectLesson}
              onNavigateNextChapter={handleContinueToNextChapter}
              onOpenCurriculum={() => setCurriculumOpen(true)}
            />

            {/* Lesson Workspace Tabs (Overview, Chapters, Bookmarks, Notes, Resources, Progress) */}
            <LessonTabs
              currentClass={cls}
              chapter={chapter}
              course={course}
              classProgress={classProgress}
              learningProgress={learningProgress}
              isClassCompleted={isClassCompleted}
              classProgressPercent={classProgressPercent}
              currentVideoTime={currentVideoTime}
              user={user}
              onPreviewResource={(res) => setPreviewResource(res)}
              onSeek={handleSeek}
            />
          </div>

          {/* ── RIGHT / PERSISTENT CURRICULUM SIDEBAR (Desktop >= 1280px) ── */}
          <div className="hidden xl:block xl:col-span-4 sticky top-20">
            <div className="h-[calc(100vh-6.5rem)] rounded-3xl overflow-hidden shadow-2xl flex flex-col">
              <CurriculumSidebar
                curriculum={unifiedCurriculum}
                currentChapterCode={chapter?.uniqueCode}
                currentClassId={activeClassId}
                onSelectClass={handleSelectLesson}
                onLockedClick={() =>
                  toast.error("Lesson Locked", "Please complete preceding lessons to unlock.")
                }
              />
            </div>
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════
          3. MOBILE / TABLET CURRICULUM SLIDE-OVER DRAWER (< 1280px)
          Rendered ONLY when opened. Exactly ONE curriculum model.
          ══════════════════════════════════════════════════════════ */}
      <CurriculumDrawer
        isOpen={curriculumOpen}
        onClose={() => setCurriculumOpen(false)}
        curriculum={unifiedCurriculum}
        currentChapterCode={chapter?.uniqueCode}
        currentClassId={activeClassId}
        onSelectClass={handleSelectLesson}
        onLockedClick={() =>
          toast.error("Lesson Locked", "Please complete preceding lessons to unlock.")
        }
      />

      {/* ══════════════════════════════════════════════════════════
          4. MODAL DIALOGS
          Chapter Completion, Keyboard Shortcuts, Resource Preview, Issue Reporting
          ══════════════════════════════════════════════════════════ */}
      <ChapterCompleteModal
        isOpen={chapterCompleteModalOpen}
        onClose={() => setChapterCompleteModalOpen(false)}
        chapter={chapter}
        nextChapter={nextChapter}
        completedLessonCount={unifiedCurriculum.activeChapter?.completedLessonsCount ?? chapterClasses.filter((c) => c.completed).length}
        totalLessonCount={unifiedCurriculum.activeChapter?.lessonsCount ?? chapterClasses.length}
        onContinueToNextChapter={handleContinueToNextChapter}
        onReviewChapter={() => {
          setChapterCompleteModalOpen(false);
          const firstInChapter = unifiedCurriculum.activeChapter?.lessons?.[0];
          if (firstInChapter) {
            handleSelectLesson(firstInChapter);
          } else if (chapterClasses.length > 0) {
            handleSelectLesson(chapterClasses[0]);
          }
        }}
      />

      <KeyboardShortcutsModal
        isOpen={shortcutsModalOpen}
        onClose={() => setShortcutsModalOpen(false)}
      />

      <ResourcePreviewModal
        resource={previewResource}
        onClose={() => setPreviewResource(null)}
      />

      {/* Video Issue Report Modal */}
      <AnimatePresence>
        {issueModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIssueModalOpen(false)}
              className="fixed inset-0 bg-black/80 backdrop-blur-md"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="issue-report-modal-title"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-surface-card border border-border rounded-3xl p-6 shadow-2xl z-10 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-warning" />
                  <h3 id="issue-report-modal-title" className="font-heading font-bold text-base text-text-primary">
                    Report Video Issue
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label="Close issue report modal"
                  onClick={() => setIssueModalOpen(false)}
                  className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSubmitIssue} className="space-y-3.5">
                <p className="text-xs text-text-muted">
                  Let us know if you are experiencing playback or audio interruptions with{" "}
                  <span className="text-text-primary font-semibold">{cls.title}</span>.
                </p>

                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-1">
                    Describe the issue
                  </label>
                  <textarea
                    rows={3}
                    required
                    placeholder="e.g. Video stalls at 04:15 or audio drops..."
                    value={issueDescription}
                    onChange={(e) => setIssueDescription(e.target.value)}
                    className="w-full glass-input p-3 text-xs sm:text-sm focus-ring resize-none rounded-xl"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setIssueModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-border bg-surface-elevated text-xs font-semibold text-text-primary hover:bg-surface-card min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingIssue || !issueDescription.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-mint text-bg-base font-bold text-xs uppercase tracking-wider hover:bg-brand-mint/90 disabled:opacity-40 min-h-[44px]"
                  >
                    {submittingIssue ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    Send Report
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function SafeClassView() {
  return (
    <ClassViewErrorBoundary>
      <ClassView />
    </ClassViewErrorBoundary>
  );
}
