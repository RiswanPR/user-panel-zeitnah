import React, { useRef, useState, useMemo, useCallback, useEffect } from 'react';
import { motion } from 'framer-motion';
import { WifiOff, RefreshCw, Loader2, Lock, Compass, ExternalLink, Copy, Check, Play } from 'lucide-react';
import VideoPlayer from '../player/VideoPlayer';
import VideoWatermark from '../player/VideoWatermark';
import FeatureErrorBoundary from '../common/FeatureErrorBoundary';
import { isIOSAppOrWebView, isZeitnahNativeApp, getUploadUrl } from '../../utils/courseUi';
import { toMilliseconds, normalizeToSeconds, fromMilliseconds } from '../../utils/playerUnits';

export default function VideoStage({
  retryUi = { pending: false, remaining: 3, seconds: 0 },
  onReportIssue,
  isS3Video,
  videoData,
  videoUrl,
  vdoCipher,
  classId,
  classTitle,
  classProgress,
  isClassCompleted,
  classProgressPercent,
  user,
  iframeRef,
  onIframeMount,
  vdoPlayerError,
  coverImage,
  onVdoReload,
  onRefreshPlaybackUrl,
  onProgressUpdate,
  onVideoEnded,
  s3PlayerRef,
  isOverlayOpen = false,
}) {
  const [showEmbeddedAnyway, setShowEmbeddedAnyway] = useState(false);
  const [copied, setCopied] = useState(false);
  const [nativeError, setNativeError] = useState(null);
  const isIOSRestricted = useMemo(() => isIOSAppOrWebView(), []);
  const [isNativeApp, setIsNativeApp] = useState(() => isZeitnahNativeApp());
  const [isBridgeChecking, setIsBridgeChecking] = useState(() => {
    if (typeof window === 'undefined') return false;
    return isIOSAppOrWebView() && !isZeitnahNativeApp();
  });

  // Distinct identifier for the current lesson to manage auto-launch & dismissal state
  const currentLessonKey = useMemo(() => {
    return classId || classProgress?.classId || vdoCipher?.playbackInfo || classTitle || 'current';
  }, [classId, classProgress?.classId, vdoCipher?.playbackInfo, classTitle]);

  const posterUrl = useMemo(() => {
    return coverImage ? getUploadUrl(coverImage) : null;
  }, [coverImage]);

  // Track auto-launch, dismissal state, and embedded stage container ref
  const stageContainerRef = useRef(null);
  const hasAutoLaunchedRef = useRef({});
  const userDismissedRef = useRef({});
  const isNativePlayerOpenRef = useRef(false);
  const lastLayoutRef = useRef(null);

  // Reset per-lesson transient UI flags when switching classes
  useEffect(() => {
    setNativeError(null);
    setShowEmbeddedAnyway(false);
  }, [currentLessonKey]);

  const setIframeRef = useCallback(
    (node) => {
      if (typeof iframeRef === 'function') {
        iframeRef(node);
      } else if (iframeRef && typeof iframeRef === 'object') {
        iframeRef.current = node;
      }
      if (typeof onIframeMount === 'function') {
        onIframeMount(node);
      }
    },
    [iframeRef, onIframeMount]
  );

  const getPlayerLayout = useCallback(() => {
    if (isOverlayOpen) {
      return { x: 0, y: 0, width: 0, height: 0, visible: false };
    }
    if (!stageContainerRef.current) return null;
    const rect = stageContainerRef.current.getBoundingClientRect();
    const isOffscreen =
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible: !isOffscreen && rect.width > 0 && rect.height > 0,
    };
  }, [isOverlayOpen]);

  const sendLayoutUpdate = useCallback((layout) => {
    if (!layout || !window.ReactNativeWebView?.postMessage) return;
    const prev = lastLayoutRef.current;
    if (
      prev &&
      prev.x === layout.x &&
      prev.y === layout.y &&
      prev.width === layout.width &&
      prev.height === layout.height &&
      prev.visible === layout.visible
    ) {
      return;
    }
    lastLayoutRef.current = layout;
    try {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          type: 'UPDATE_VDOCIPHER_LAYOUT',
          payload: { layout },
        })
      );
    } catch {
      // Ignore
    }
  }, []);

  // Continuously verify if bridge attaches after initial render tick (prevents race conditions)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isZeitnahNativeApp()) {
      setIsNativeApp(true);
      setIsBridgeChecking(false);
      return;
    }
    const checkBridge = () => {
      if (isZeitnahNativeApp()) {
        setIsNativeApp(true);
        setIsBridgeChecking(false);
      }
    };
    const interval = setInterval(checkBridge, 50);
    const timer = setTimeout(() => {
      clearInterval(interval);
      setIsBridgeChecking(false);
    }, 400);
    return () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, []);

  const handlePlayNative = useCallback(() => {
    setNativeError(null);
    if (typeof window === 'undefined') return false;

    const bridge = window.ReactNativeWebView;
    if (!bridge || typeof bridge.postMessage !== 'function') {
      setNativeError('Native app bridge is connecting. Tap to retry.');
      return false;
    }

    if (!vdoCipher?.otp || !vdoCipher?.playbackInfo) {
      setNativeError('Preparing video stream. Please wait a moment.');
      return false;
    }

    // Reset dismissal flag when user explicitly triggers playback
    userDismissedRef.current[currentLessonKey] = false;
    isNativePlayerOpenRef.current = true;

    const layout = getPlayerLayout();
    lastLayoutRef.current = layout;

    // Calculate resume position in milliseconds (replays of completed classes start at 0)
    const isAlreadyCompleted = Boolean(classProgress?.completed) || Number(classProgressPercent || 0) >= 90;
    const resumeTimeMs = !isAlreadyCompleted && Number(classProgress?.lastPositionSeconds || 0) > 2
      ? toMilliseconds(classProgress.lastPositionSeconds)
      : 0;

    try {
      bridge.postMessage(
        JSON.stringify({
          type: 'PLAY_VDOCIPHER_NATIVE',
          payload: {
            otp: vdoCipher.otp,
            playbackInfo: vdoCipher.playbackInfo,
            classId: classProgress?.classId || classId,
            title: classTitle || 'Lesson Video',
            resumeTimeMs,
            layout,
          },
        })
      );
      return true;
    } catch {
      isNativePlayerOpenRef.current = false;
      lastLayoutRef.current = null;
      setNativeError('Failed to open native player. Tap to retry.');
      return false;
    }
  }, [vdoCipher, classId, classProgress, classProgressPercent, classTitle, currentLessonKey, getPlayerLayout]);

  // Auto-launch native hardware player when lesson loads with valid credentials
  useEffect(() => {
    if (!isNativeApp) return;
    if (!vdoCipher?.otp || !vdoCipher?.playbackInfo) return;

    // Do not auto-launch if already launched for this lesson or if dismissed by user
    if (hasAutoLaunchedRef.current[currentLessonKey]) return;
    if (userDismissedRef.current[currentLessonKey]) return;
    if (isNativePlayerOpenRef.current) return;

    hasAutoLaunchedRef.current[currentLessonKey] = true;
    handlePlayNative();
  }, [isNativeApp, vdoCipher?.otp, vdoCipher?.playbackInfo, currentLessonKey, handlePlayNative]);

  // Synchronize native player visibility immediately when overlay or modal drawer opens/closes
  useEffect(() => {
    if (!isNativeApp || !isNativePlayerOpenRef.current) return;
    if (typeof window !== 'undefined' && window.__isNativeVdoFullscreen) return;
    const layout = getPlayerLayout();
    if (layout) {
      sendLayoutUpdate(layout);
    }
  }, [isOverlayOpen, isNativeApp, getPlayerLayout, sendLayoutUpdate]);

  useEffect(() => {
    window.__onNativeVdoProgress = (event) => {
      // Guard against stale callbacks from a previous lesson
      const activeClassIdentifier = classId || classProgress?.classId;
      if (event?.classId && activeClassIdentifier && event.classId !== activeClassIdentifier) {
        return;
      }

      if (event?.completed) {
        if (onProgressUpdate) {
          onProgressUpdate({ completed: true, classId: event?.classId || activeClassIdentifier });
        }
        return;
      }

      // Explicitly normalize units: native SDK passes ms in *Ms fields, web/seconds handlers pass seconds
      const currentTimeSeconds =
        typeof event?.currentTimeSeconds === 'number'
          ? normalizeToSeconds(event.currentTimeSeconds)
          : typeof event?.currentTimeMs === 'number'
          ? fromMilliseconds(event.currentTimeMs)
          : typeof event?.currentTime === 'number'
          ? normalizeToSeconds(event.currentTime)
          : 0;

      const durationSeconds =
        typeof event?.durationSeconds === 'number' && event.durationSeconds > 0
          ? normalizeToSeconds(event.durationSeconds)
          : typeof event?.durationMs === 'number' && event.durationMs > 0
          ? fromMilliseconds(event.durationMs)
          : undefined;

      if (typeof currentTimeSeconds === 'number' && onProgressUpdate) {
        onProgressUpdate({
          currentTime: currentTimeSeconds,
          ...(typeof durationSeconds === 'number' ? { duration: durationSeconds } : {}),
          classId: event?.classId || activeClassIdentifier,
        });
      }
    };
    window.__onNativeVdoError = (errorMsg) => {
      isNativePlayerOpenRef.current = false;
      lastLayoutRef.current = null;
      setNativeError(typeof errorMsg === 'string' ? errorMsg : 'Native player encountered an error');
    };
    window.__onNativeVdoPlayerClosed = (closedLessonId) => {
      const activeClassIdentifier = classId || classProgress?.classId || currentLessonKey;

      if (closedLessonId && typeof closedLessonId === 'string') {
        userDismissedRef.current[closedLessonId] = true;
        // Ignore stale close callbacks from another lesson to prevent dismissing current lesson
        if (closedLessonId !== activeClassIdentifier && closedLessonId !== currentLessonKey) {
          return;
        }
        isNativePlayerOpenRef.current = false;
        lastLayoutRef.current = null;
        return;
      }

      // Legacy unparameterized callbacks (missing/null closedLessonId):
      // A callback with no lesson ID must never mark the currently active lesson as user-dismissed,
      // and must never clear or overwrite a newer lesson's launch/open flags.
    };
    return () => {
      delete window.__onNativeVdoProgress;
      delete window.__onNativeVdoError;
      delete window.__onNativeVdoPlayerClosed;
    };
  }, [onProgressUpdate, currentLessonKey, classId, classProgress?.classId]);

  // Ensure embedded player is cleanly closed if user navigates away or switches lessons
  useEffect(() => {
    return () => {
      if (isNativePlayerOpenRef.current) {
        try {
          window.ReactNativeWebView?.postMessage?.(
            JSON.stringify({ type: 'CLOSE_VDOCIPHER_NATIVE' })
          );
        } catch {
          // Ignore unmount postMessage error
        }
        isNativePlayerOpenRef.current = false;
        lastLayoutRef.current = null;
      }
    };
  }, [currentLessonKey]);

  // Keep native embedded player layout synchronized when scrolling, resizing, or switching orientation
  useEffect(() => {
    if (!isNativeApp) return;

    let rafId = null;
    const handleScrollOrResize = () => {
      if (typeof window !== 'undefined' && window.__isNativeVdoFullscreen) return;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!isNativePlayerOpenRef.current) return;
        if (typeof window !== 'undefined' && window.__isNativeVdoFullscreen) return;
        const layout = getPlayerLayout();
        if (layout) {
          sendLayoutUpdate(layout);
        }
      });
    };

    window.addEventListener('scroll', handleScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    window.addEventListener('orientationchange', handleScrollOrResize, { passive: true });

    let observer = null;
    if (typeof IntersectionObserver !== 'undefined' && stageContainerRef.current) {
      observer = new IntersectionObserver(
        () => {
          handleScrollOrResize();
        },
        { threshold: [0, 0.1, 0.5, 1.0] }
      );
      observer.observe(stageContainerRef.current);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScrollOrResize, { capture: true });
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('orientationchange', handleScrollOrResize);
      if (observer) observer.disconnect();
    };
  }, [isNativeApp, getPlayerLayout, sendLayoutUpdate]);

  const getCleanLessonUrl = () => {
    try {
      const parsed = new URL(window.location.href);
      parsed.searchParams.delete('open_external');
      parsed.searchParams.delete('target');
      parsed.searchParams.delete('fallback');
      return parsed.toString();
    } catch {
      return window.location.origin + window.location.pathname;
    }
  };

  const handleOpenInSafari = () => {
    const cleanUrl = getCleanLessonUrl();

    // 1. Send clean URL through native React Native bridge if inside ZeitnahMobile app
    if (
      typeof window !== 'undefined' &&
      window.ReactNativeWebView &&
      typeof window.ReactNativeWebView.postMessage === 'function'
    ) {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          type: 'OPEN_IN_SAFARI',
          url: cleanUrl,
        })
      );
      return;
    }

    // 2. Standard web fallback for third-party iOS browsers
    try {
      window.open(cleanUrl, '_blank', 'noopener,noreferrer');
    } catch {
      window.location.href = cleanUrl;
    }
  };

  const handleCopyLink = async () => {
    const cleanUrl = getCleanLessonUrl();
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  return (
    <div className="relative w-full rounded-2xl sm:rounded-3xl overflow-hidden border border-border bg-black shadow-2xl shadow-black/80 transition-all">
      {/* Top subtle ambient glow line */}
      <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-brand-mint/40 to-transparent z-10" />

      {/* Video Box with strict 16:9 Aspect Ratio (preserved dark stage) */}
      <FeatureErrorBoundary featureName="Video Player">
        <div
          ref={stageContainerRef}
          className="relative aspect-video w-full bg-black overflow-hidden flex items-center justify-center"
        >
          {/* Dynamic Floating Watermark for non-S3/VdoCipher videos */}
          {!isS3Video && <VideoWatermark user={user} />}

          {isS3Video ? (
            videoData?.playbackUrl ? (
              <VideoPlayer
                key={classId || videoData.playbackUrl}
                src={videoData.playbackUrl}
                refreshUrl={onRefreshPlaybackUrl}
                watermarkData={videoData.watermarkData}
                initialTime={isClassCompleted ? 0 : Number(classProgress?.lastPositionSeconds || 0)}
                onProgress={onProgressUpdate}
                onEnded={onVideoEnded}
                playerRef={s3PlayerRef}
              />
            ) : videoData?.error ? (
              <div className="flex flex-col items-center justify-center p-6 text-center text-white space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-400 flex items-center justify-center">
                  <WifiOff className="w-6 h-6" />
                </div>
                <h4 className="text-base font-bold">Failed to load secure video stream</h4>
                <p className="text-xs text-text-muted max-w-sm">
                  We could not verify your playback session. Please check your network connection and retry.
                </p>
                <button
                  type="button"
                  onClick={onRefreshPlaybackUrl}
                  className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-xl bg-brand-mint text-brand-navy font-bold text-xs uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry Playback
                </button>
              </div>
            ) : (
              /* Shimmering Loading Skeleton */
              <div className="absolute inset-0 bg-neutral-950 flex flex-col items-center justify-center space-y-3">
                <Loader2 className="w-8 h-8 text-brand-mint animate-spin" />
                <span className="text-xs font-medium text-white/60 tracking-wider">
                  Initializing secure stream...
                </span>
              </div>
            )
          ) : (videoUrl || vdoPlayerError) ? (
            isNativeApp ? (
              /* Unified Native Video Player Surface for ZeitnahMobile App */
              <div
                role="button"
                tabIndex={0}
                aria-label={vdoCipher?.otp ? `Play ${classTitle || 'lesson video'}` : 'Preparing video player'}
                onClick={handlePlayNative}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handlePlayNative();
                  }
                }}
                className="absolute inset-0 z-20 w-full h-full bg-black flex items-center justify-center cursor-pointer select-none group overflow-hidden focus:outline-none focus:ring-2 focus:ring-brand-mint/60 focus:ring-offset-2 focus:ring-offset-black"
              >
                {/* Poster Image / Backdrop */}
                {posterUrl ? (
                  <img
                    src={posterUrl}
                    alt={classTitle || 'Lesson Thumbnail'}
                    className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                  />
                ) : (
                  <div className="absolute inset-0 bg-gradient-to-br from-neutral-950 via-[#070B14] to-neutral-900" />
                )}

                {/* Dark Scrim / Vignette overlay */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/30 pointer-events-none" />

                {/* Ambient Center Glow */}
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-80 h-40 bg-brand-mint/15 rounded-full blur-3xl pointer-events-none group-hover:bg-brand-mint/25 transition-all duration-500" />

                {/* Top Subtle HD Native Player Badge */}
                <div className="absolute top-3.5 left-3.5 sm:top-4 sm:left-4 z-10 flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/60 backdrop-blur-md border border-white/10 text-[10px] sm:text-xs font-mono uppercase tracking-wider text-white/90 shadow-lg pointer-events-none">
                  <span className="w-1.5 h-1.5 rounded-full bg-brand-mint animate-pulse" />
                  <span className="font-bold text-brand-mint">HD</span>
                  <span className="text-white/30">•</span>
                  <span>Native Player</span>
                </div>

                {/* Center Action (Play Icon or Spinner) */}
                <div className="relative z-10 flex flex-col items-center justify-center space-y-3">
                  {!vdoCipher?.otp || !vdoCipher?.playbackInfo ? (
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-black/70 backdrop-blur-md border border-white/20 flex items-center justify-center shadow-2xl">
                        <Loader2 className="w-8 h-8 text-brand-mint animate-spin" />
                      </div>
                      <span className="text-xs font-medium text-white/70 tracking-wide drop-shadow">
                        Preparing secure stream...
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center space-y-2 group-hover:scale-110 active:scale-95 transition-transform duration-300 ease-out">
                      <div className="relative flex items-center justify-center">
                        <div className="absolute inset-0 rounded-full bg-brand-mint/30 blur-xl group-hover:bg-brand-mint/50 transition-all duration-300" />
                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-brand-mint text-brand-navy flex items-center justify-center shadow-2xl shadow-brand-mint/40 group-hover:bg-brand-mint/95 transition-all">
                          <Play className="w-7 h-7 sm:w-8 sm:h-8 fill-brand-navy translate-x-0.5" />
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-white/90 tracking-wide drop-shadow">
                        Tap to play
                      </span>
                    </div>
                  )}
                </div>

                {/* Bottom Lesson Title Bar */}
                <div className="absolute bottom-3 left-3 sm:bottom-4 sm:left-4 right-3 sm:right-4 z-10 pointer-events-none">
                  <h3 className="text-xs sm:text-sm font-semibold text-white/90 truncate drop-shadow-md">
                    {classTitle || 'Lesson Video'}
                  </h3>
                </div>

                {/* Optional Error Notification Banner (Kept accessible only when genuinely needed) */}
                {nativeError && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute inset-x-4 top-14 sm:top-16 z-30 mx-auto max-w-md p-3 rounded-xl bg-neutral-950/95 backdrop-blur-md border border-rose-500/30 text-white shadow-2xl flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 text-rose-300 flex-1 min-w-0">
                      <WifiOff className="w-4 h-4 shrink-0 text-rose-400" />
                      <span className="truncate">{nativeError}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handlePlayNative}
                        className="px-2.5 py-1 min-h-[32px] rounded-lg bg-brand-mint text-brand-navy font-bold text-[11px] uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={handleOpenInSafari}
                        className="px-2.5 py-1 min-h-[32px] rounded-lg border border-white/20 bg-white/10 text-white font-medium text-[11px] hover:bg-white/20 transition-all cursor-pointer"
                      >
                        Safari
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : isBridgeChecking ? (
              /* Transient bridge-check stage while ZeitnahMobile attaches bridge; prevents Safari fallback flicker */
              <div className="absolute inset-0 z-20 bg-[#070B14] flex flex-col items-center justify-center p-6 text-center text-white select-none">
                <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-black/70 backdrop-blur-md border border-white/20 flex items-center justify-center shadow-2xl mb-3">
                  <Loader2 className="w-8 h-8 text-brand-mint animate-spin" />
                </div>
                <span className="text-xs font-medium text-white/70 tracking-wide drop-shadow">
                  Connecting player...
                </span>
              </div>
            ) : isIOSRestricted && !showEmbeddedAnyway ? (
              /* Dedicated Apple FairPlay DRM Stage for iOS In-App WebViews outside ZeitnahMobile */
              <div className="absolute inset-0 z-20 bg-[#070B14] flex flex-col items-center justify-center p-6 text-center text-white select-none">
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-72 h-36 bg-brand-mint/10 rounded-full blur-3xl pointer-events-none" />

                <div className="w-14 h-14 rounded-2xl bg-brand-mint/10 border border-brand-mint/30 flex items-center justify-center text-brand-mint mb-4 shadow-lg shadow-brand-mint/10 relative z-10">
                  <Compass className="w-7 h-7 text-brand-mint" />
                </div>

                <h3 className="text-base sm:text-lg font-heading font-extrabold text-white mb-2 relative z-10 tracking-tight">
                  Play in Safari Browser
                </h3>

                <p className="text-xs sm:text-sm text-text-muted max-w-sm mb-5 relative z-10 leading-relaxed">
                  Apple FairPlay DRM requires the official Safari browser on iOS devices. Tap below to watch this lesson in full HD.
                </p>

                <div className="flex flex-col sm:flex-row items-center gap-3 relative z-10">
                  <button
                    type="button"
                    onClick={handleOpenInSafari}
                    className="inline-flex items-center gap-2 px-6 py-3 min-h-[44px] bg-brand-mint text-brand-navy font-bold text-xs uppercase tracking-wider rounded-xl hover:bg-brand-mint/90 shadow-lg shadow-brand-mint/20 active:scale-95 transition-all cursor-pointer"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Watch in Safari Browser
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-white text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-brand-mint" />}
                    <span>{copied ? 'Link Copied' : 'Copy Lesson Link'}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowEmbeddedAnyway(true)}
                  className="mt-4 text-[11px] text-text-muted hover:text-white transition-colors underline decoration-white/20 underline-offset-4 cursor-pointer relative z-10"
                >
                  Try In-App Player
                </button>
              </div>
            ) : (
              <>
                {videoUrl && (
                  <iframe
                    key={vdoCipher?.otp || videoUrl}
                    ref={setIframeRef}
                    src={videoUrl}
                    className="h-full w-full block border-0"
                    allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                    allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin"
                    title={classTitle || 'Video Lecture'}
                  />
                )}
                {vdoPlayerError && (
                  <div className="absolute inset-0 z-40 bg-black flex items-center justify-center p-2.5 sm:p-6 overflow-y-auto">
                    <div className="w-full max-w-md my-auto rounded-xl sm:rounded-2xl border border-border bg-surface-card p-3 sm:p-7 shadow-2xl flex flex-col items-center text-center">
                      <div className="w-8 h-8 sm:w-12 sm:h-12 rounded-full bg-warning/20 flex items-center justify-center text-warning mb-1.5 sm:mb-4 shrink-0">
                        <WifiOff className="w-4 h-4 sm:w-6 sm:h-6" />
                      </div>
                      <h3 className="text-sm sm:text-lg font-bold text-text-primary mb-1 sm:mb-2">
                        {typeof vdoPlayerError === 'object' && vdoPlayerError?.title
                          ? vdoPlayerError.title
                          : 'Video Stream Notice'}
                      </h3>
                      <p className="text-[11px] sm:text-sm text-text-secondary text-center max-w-sm mb-2 sm:mb-5 leading-snug">
                        {typeof vdoPlayerError === 'string'
                          ? vdoPlayerError
                          : vdoPlayerError?.message ||
                            'Stream interrupted by network jitter. Click below to fetch a fresh authenticated session.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 mb-2 sm:mb-3">
                        {onReportIssue && (
                          <button type="button" onClick={onReportIssue} className="underline text-xs sm:text-sm cursor-pointer text-text-secondary hover:text-text-primary">Report Issue</button>
                        )}
                        {vdoPlayerError?.isRetryable !== false && (
                          <p role="status" aria-live="polite" className="text-[11px] sm:text-xs text-text-secondary">
                            {retryUi.pending
                              ? 'Reconnecting to secure player…'
                              : retryUi.remaining === 0
                              ? 'Please try again later or report the issue.'
                              : retryUi.seconds > 0
                              ? `Retry available in ${retryUi.seconds}s (${retryUi.remaining} retries remaining)`
                              : `${retryUi.remaining} retries remaining`}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
                        {vdoPlayerError?.isRetryable !== false && onVdoReload && (
                          <button
                            type="button"
                            onClick={onVdoReload}
                            disabled={retryUi.pending || retryUi.seconds > 0 || retryUi.remaining === 0}
                            aria-busy={retryUi.pending}
                            className="inline-flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 min-h-[44px] bg-brand-mint text-brand-navy font-bold text-xs uppercase tracking-wider rounded-xl hover:bg-brand-mint/90 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <RefreshCw className={`w-4 h-4 ${retryUi.pending ? 'animate-spin' : ''}`} />
                            {retryUi.pending ? 'Reconnecting…' : retryUi.remaining === 0 ? 'Retry limit reached' : retryUi.seconds > 0 ? `Retry in ${retryUi.seconds}s` : 'Retry Playback'}
                          </button>
                        )}
                        {(typeof vdoPlayerError === 'object'
                          ? vdoPlayerError?.showSafariFallback
                          : isIOSRestricted) && (
                          <button
                            type="button"
                            onClick={handleOpenInSafari}
                            className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] bg-surface-elevated hover:bg-surface-elevated/80 text-text-primary font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer border border-border"
                          >
                            <Compass className="w-4 h-4 text-brand-primary dark:text-brand-mint" />
                            Open in Safari
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )
          ) : (
            <div className="flex flex-col items-center justify-center p-6 text-center text-white space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-400 flex items-center justify-center">
                <WifiOff className="w-6 h-6" />
              </div>
              <p className="text-sm font-semibold">
                Secure video session could not be loaded.
              </p>
              <p className="text-xs text-text-muted max-w-sm">
                Please check your connection and retry to fetch a fresh playback token.
              </p>
              {onReportIssue && (
                <button type="button" onClick={onReportIssue} className="underline text-xs text-text-secondary hover:text-white cursor-pointer">
                  Report Issue
                </button>
              )}
              <p role="status" aria-live="polite" className="text-xs text-text-secondary">
                {retryUi.pending
                  ? 'Reconnecting to secure player…'
                  : retryUi.remaining === 0
                  ? 'Please try again later or report the issue.'
                  : retryUi.seconds > 0
                  ? `Retry available in ${retryUi.seconds}s (${retryUi.remaining} retries remaining)`
                  : `${retryUi.remaining} retries remaining`}
              </p>
              {onVdoReload && (
                <button
                  type="button"
                  onClick={onVdoReload}
                  disabled={retryUi.pending || retryUi.seconds > 0 || retryUi.remaining === 0}
                  aria-busy={retryUi.pending}
                  className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-xl bg-brand-mint text-brand-navy font-bold text-xs uppercase tracking-wider hover:bg-brand-mint/90 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryUi.pending ? 'animate-spin' : ''}`} />
                  {retryUi.pending ? 'Reconnecting…' : retryUi.remaining === 0 ? 'Retry limit reached' : retryUi.seconds > 0 ? `Retry in ${retryUi.seconds}s` : 'Retry Video'}
                </button>
              )}
            </div>
          )}
        </div>
      </FeatureErrorBoundary>

      {/* Persistent Micro-Progress Strip below player (Semantic Progressbar A11Y-001) */}
      <div
        role="progressbar"
        aria-label="Lesson video completion progress"
        aria-valuenow={classProgressPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1 w-full bg-border/60 relative overflow-hidden"
      >
        <div
          className={`h-full transition-all duration-300 ${
            isClassCompleted
              ? 'bg-emerald-400'
              : 'bg-gradient-to-r from-brand-mint to-brand-yellow'
          }`}
          style={{ width: `${classProgressPercent}%` }}
        />
      </div>
    </div>
  );
}
