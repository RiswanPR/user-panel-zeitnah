import ZeitnahZMotif from "./ZeitnahZMotif";

/**
 * CourseCoverFallback
 *
 * Branded visual fallback for missing or unreachable course cover art.
 * Avoids raw broken <img> icons and intrusive "NO IMAGE" placeholder text.
 */
export default function CourseCoverFallback({ type, className = "" }) {
  const isRecording =
    String(type || "")
      .trim()
      .toLowerCase() === "recording";

  return (
    <div
      aria-hidden="true"
      className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br from-surface-elevated via-surface-card to-bg-elevated ${className}`}
    >
      <div
        className={`pointer-events-none h-24 w-24 select-none opacity-[0.14] ${
          isRecording ? "text-brand-yellow" : "text-brand-mint"
        }`}
      >
        <ZeitnahZMotif
          variant={isRecording ? "yellow" : "mint"}
          className="h-full w-full rotate-6"
        />
      </div>
    </div>
  );
}
