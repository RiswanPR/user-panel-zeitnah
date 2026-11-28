import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../services/api';

const cache = new Map();
// Maps url -> { promise, controller, subscribers: Set<symbol> }
const pendingRequests = new Map();

if (typeof window !== 'undefined') {
  const clearAllCachedResponses = () => {
    cache.clear();
  };
  window.addEventListener('zeitnah:auth:logout', clearAllCachedResponses);
  window.addEventListener('zeitnah:auth:login', clearAllCachedResponses);
  window.addEventListener('storage', (event) => {
    if (!event?.key || (event.key === 'sessionExpiresAt' && event.newValue === null)) {
      cache.clear();
    }
  });
}

/**
 * Generic data-fetching hook with caching, dedup, retry, and stale-while-revalidate.
 *
 * @param {string} url – API endpoint
 * @param {object} options
 * @param {number} [options.cacheTTL=0] – Cache TTL in ms. 0 = no cache
 * @param {boolean} [options.enabled=true] – Whether to fetch on mount
 * @param {number} [options.retries=2] – Number of retries on 5xx errors
 * @param {*} [options.initialData=null] – Fallback data for SSR / instant display
 * @param {Function} [options.onSuccess] – Callback after successful fetch
 * @param {Function} [options.onError] – Callback after failed fetch
 */
export function useApi(url, {
  cacheTTL = 0,
  enabled = true,
  retries = 2,
  initialData = null,
  onSuccess,
  onError,
} = {}) {
  const [data, setData] = useState(() => {
    // Use cached data for instant display if available
    if (cacheTTL > 0 && cache.has(url)) {
      const entry = cache.get(url);
      if (Date.now() - entry.timestamp < cacheTTL) {
        return entry.data;
      }
    }
    return initialData;
  });
  const [loading, setLoading] = useState(!data);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);
  const mountedRef = useRef(true);
  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
    onErrorRef.current = onError;
  }, [onSuccess, onError]);

  const fetchData = useCallback(async (showLoading = true) => {
    if (!url) return;

    // Cancel only this subscriber's previous subscription
    abortRef.current?.abort();
    const subscriberController = new AbortController();
    abortRef.current = subscriberController;
    const subscriberId = Symbol('useApiSubscriber');

    // Dedup: reuse pending shared request while keeping subscriber abort isolation
    if (pendingRequests.has(url)) {
      const pending = pendingRequests.get(url);
      pending.subscribers.add(subscriberId);
      subscriberController.signal.addEventListener(
        'abort',
        () => {
          pending.subscribers.delete(subscriberId);
          if (pending.subscribers.size === 0) {
            pending.controller.abort();
          }
        },
        { once: true },
      );

      if (showLoading) setLoading(true);
      try {
        const result = await pending.promise;
        if (mountedRef.current && !subscriberController.signal.aborted) {
          setData(result);
          setError(null);
          setLoading(false);
          onSuccessRef.current?.(result);
        }
      } catch (err) {
        if (
          err?.isCancelled ||
          err?.name === 'CanceledError' ||
          err?.name === 'AbortError' ||
          subscriberController.signal.aborted
        ) {
          return;
        }
        if (mountedRef.current) {
          setError(err);
          setLoading(false);
          onErrorRef.current?.(err);
        }
      }
      return;
    }

    if (showLoading) setLoading(true);
    const sharedController = new AbortController();
    const subscribers = new Set([subscriberId]);
    subscriberController.signal.addEventListener(
      'abort',
      () => {
        subscribers.delete(subscriberId);
        if (subscribers.size === 0) {
          sharedController.abort();
        }
      },
      { once: true },
    );

    const request = (async () => {
      let lastError = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await api.get(url, { signal: sharedController.signal });
          const result = res.data;

          // Cache it
          if (cacheTTL > 0) {
            cache.set(url, { data: result, timestamp: Date.now() });
          }

          return result;
        } catch (err) {
          lastError = err;
          if (
            err?.isCancelled ||
            err?.name === 'CanceledError' ||
            err?.name === 'AbortError' ||
            sharedController.signal.aborted
          ) {
            throw err;
          }
          // Only retry on 5xx
          if (!err?.response || err.response?.status < 500 || attempt === retries) throw err;
          // Exponential backoff
          await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 500));
        }
      }
      throw lastError;
    })();

    pendingRequests.set(url, { promise: request, controller: sharedController, subscribers });

    try {
      const result = await request;
      if (mountedRef.current && !subscriberController.signal.aborted) {
        setData(result);
        setError(null);
        onSuccessRef.current?.(result);
      }
    } catch (err) {
      if (
        err?.isCancelled ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError' ||
        subscriberController.signal.aborted
      ) {
        return;
      }
      if (mountedRef.current) {
        setError(err);
        onErrorRef.current?.(err);
      }
    } finally {
      pendingRequests.delete(url);
      if (mountedRef.current && !subscriberController.signal.aborted) {
        setLoading(false);
      }
    }
  }, [url, cacheTTL, retries]);

  // Initial fetch
  useEffect(() => {
    mountedRef.current = true;
    if (enabled) {
      // Delay fetching by a tick to prevent React 19 cascading renders warning
      Promise.resolve().then(() => {
        if (mountedRef.current) fetchData();
      });
    }
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, [fetchData, enabled]);

  const refetch = useCallback(() => fetchData(true), [fetchData]);
  const mutate = useCallback((newData) => {
    setData(newData);
    if (cacheTTL > 0 && url) {
      cache.set(url, { data: newData, timestamp: Date.now() });
    }
  }, [cacheTTL, url]);

  return { data, loading, error, refetch, mutate };
}

/** Invalidate a specific cache entry */
export function invalidateCache(url) {
  cache.delete(url);
}

/** Clear all cache */
export function clearCache() {
  cache.clear();
}

export default useApi;
