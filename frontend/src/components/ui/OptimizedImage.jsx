import { useState, useCallback, useEffect } from 'react';
import { useIntersectionObserver } from '../../hooks/useIntersectionObserver';

/**
 * Optimized image component with lazy loading, fade-in, and error fallback.
 *
 * @param {string} src – Image URL
 * @param {string} alt – Alt text
 * @param {string|React.ReactNode|null} [fallback] – Custom fallback node, or null to suppress fallback UI
 * @param {string} [className] – Additional classes for the image
 * @param {string} [containerClassName] – Additional classes for the wrapper
 * @param {boolean} [eager=false] – Skip lazy loading (for above-fold images)
 * @param {string} [fetchPriority] – 'high' | 'low' | 'auto'
 */
export default function OptimizedImage({
  src,
  alt,
  fallback,
  className = '',
  containerClassName = '',
  eager = false,
  fetchPriority,
  ...rest
}) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const { targetRef, isIntersecting } = useIntersectionObserver({
    rootMargin: '300px',
    threshold: 0,
    triggerOnce: true,
  });

  useEffect(() => {
    setLoaded(false);
    setError(false);
  }, [src]);

  const shouldLoad = eager || isIntersecting;

  const handleLoad = useCallback(() => setLoaded(true), []);
  const handleError = useCallback(() => setError(true), []);

  if (error || !src) {
    if (fallback === null) {
      return null;
    }
    return (
      <div
        ref={targetRef}
        className={`flex items-center justify-center bg-bg-elevated text-text-muted ${containerClassName}`}
      >
        {fallback !== undefined ? (
          fallback
        ) : (
          <span className="text-xs font-medium uppercase tracking-wider opacity-40">
            No Image
          </span>
        )}
      </div>
    );
  }

  return (
    <div ref={targetRef} className={`relative overflow-hidden ${containerClassName}`}>
      {/* Shimmer placeholder */}
      {!loaded && (
        <div className="absolute inset-0 shimmer" />
      )}

      {shouldLoad && (
        <img
          src={src}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={fetchPriority || (eager ? 'high' : 'auto')}
          onLoad={handleLoad}
          onError={handleError}
          className={`transition-opacity duration-500 ${loaded ? 'opacity-100' : 'opacity-0'
            } ${className}`}
          {...rest}
        />
      )}
    </div>
  );
}
