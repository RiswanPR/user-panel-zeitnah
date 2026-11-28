/**
 * ZEITNAH LMS — CANONICAL STORAGE & DEVICE ABSTRACTION
 *
 * Provides a unified, platform-agnostic storage and device identification interface
 * supporting:
 *  1. Modern Web (localStorage + in-memory cache)
 *  2. Native Mobile / Capacitor (WKWebView / Android WebView persistence bridge)
 */

// Web-safe Capacitor and Preferences abstractions
const Capacitor = {
  isNativePlatform: (): boolean =>
    typeof window !== 'undefined' && Boolean((window as any).Capacitor?.isNativePlatform?.()),
};

const Preferences = {
  get: async ({ key }: { key: string }): Promise<{ value: string | null }> => {
    if (typeof window !== 'undefined' && (window as any).Capacitor?.Plugins?.Preferences) {
      return (window as any).Capacitor.Plugins.Preferences.get({ key });
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      return { value: window.localStorage.getItem(key) };
    }
    return { value: null };
  },
  set: async ({ key, value }: { key: string; value: string }): Promise<void> => {
    if (typeof window !== 'undefined' && (window as any).Capacitor?.Plugins?.Preferences) {
      await (window as any).Capacitor.Plugins.Preferences.set({ key, value });
      return;
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  },
  remove: async ({ key }: { key: string }): Promise<void> => {
    if (typeof window !== 'undefined' && (window as any).Capacitor?.Plugins?.Preferences) {
      await (window as any).Capacitor.Plugins.Preferences.remove({ key });
      return;
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  },
  keys: async (): Promise<{ keys: string[] }> => {
    if (typeof window !== 'undefined' && (window as any).Capacitor?.Plugins?.Preferences) {
      return (window as any).Capacitor.Plugins.Preferences.keys();
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k) keys.push(k);
      }
      return { keys };
    }
    return { keys: [] };
  },
};

export interface BrowserFingerprint {
  userAgent: string;
  language: string;
  platform: string;
  screenResolution: string;
  timezone: string;
}

export const STORAGE_KEYS = {
  TOKEN: 'token',
  REFRESH_TOKEN: 'refreshToken',
  SESSION_EXPIRES_AT: 'sessionExpiresAt',
  DEVICE_ID: 'device_id',
  APP_VERSION: 'app_version',
  USER: 'user',
  LOGIN_EMAIL: 'login_email',
  REGISTER_NAME: 'register_name',
  REGISTER_EMAIL: 'register_email',
  THEME_PREFERENCE: 'zn_theme_preference_v1',
} as const;

// Synchronous in-memory cache for ultra-fast access in axios interceptors
const memoryCache = new Map<string, string>();

/** Resolves API base URL safely across localhost development and production builds. */
export function getApiBaseUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_BASE_URL) {
    return (import.meta as any).env.VITE_API_BASE_URL;
  }
  if (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return 'http://localhost:3000/api';
  }
  return 'https://zeitnahacademy.com/api';
}

class StorageService {
  private isBrowser: boolean;
  private isNative: boolean;
  private nativeInitPromise: Promise<void> | null = null;
  private dirtyKeys = new Set<string>();

  constructor() {
    this.isBrowser = typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
    this.isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();

    if (this.isBrowser) {
      try {
        // Security: never retain bearer access or refresh tokens in web localStorage
        // (web relies on HttpOnly cookies + in-memory access tokens hydrated on load)
        if (!this.isNative) {
          window.localStorage.removeItem(STORAGE_KEYS.TOKEN);
          window.localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
        }

        // Pre-populate memory cache from available storage
        for (let i = 0; i < window.localStorage.length; i++) {
          const key = window.localStorage.key(i);
          if (key) {
            if (!this.isNative && this.isMemoryOnlyAuthKey(key)) continue;
            const val = window.localStorage.getItem(key);
            if (val !== null) memoryCache.set(key, val);
          }
        }

        // Cross-tab synchronization: keep memory cache updated and propagate logouts across tabs
        window.addEventListener('storage', (event: StorageEvent) => {
          if (!event.key) {
            const hadSession =
              memoryCache.has(STORAGE_KEYS.TOKEN) ||
              memoryCache.has(STORAGE_KEYS.SESSION_EXPIRES_AT);
            memoryCache.clear();
            if (hadSession) {
              window.dispatchEvent(new CustomEvent('zeitnah:auth:logout'));
            }
            return;
          }
          if (!this.isNative && this.isMemoryOnlyAuthKey(event.key)) {
            return;
          }
          if (event.key === STORAGE_KEYS.SESSION_EXPIRES_AT && event.newValue === null) {
            memoryCache.delete(STORAGE_KEYS.TOKEN);
            memoryCache.delete(STORAGE_KEYS.REFRESH_TOKEN);
            memoryCache.delete(STORAGE_KEYS.SESSION_EXPIRES_AT);
            window.dispatchEvent(new CustomEvent('zeitnah:auth:logout'));
            return;
          }
          if (event.newValue === null) {
            memoryCache.delete(event.key);
          } else {
            memoryCache.set(event.key, event.newValue);
          }
        });
      } catch (e) {
        console.warn('[StorageService] LocalStorage pre-warm/sync setup failed:', e);
      }
    }

    // Pre-warm memory cache from Native Preferences asynchronously
    if (this.isNative) {
      this.nativeInitPromise = this.initNativeCache();
    }
  }

  public ready(): Promise<void> {
    return this.nativeInitPromise || Promise.resolve();
  }

  private async initNativeCache(): Promise<void> {
    try {
      const { keys } = await Preferences.keys();
      for (const key of keys) {
        if (this.dirtyKeys.has(key)) continue;
        const { value } = await Preferences.get({ key });
        if (value !== null && !this.dirtyKeys.has(key)) {
          memoryCache.set(key, value);
        }
      }
    } catch (e) {
      console.warn('[StorageService] Native Preferences pre-warm failed:', e);
    }
  }

  private isMemoryOnlyAuthKey(key: string): boolean {
    return key === STORAGE_KEYS.TOKEN || key === STORAGE_KEYS.REFRESH_TOKEN;
  }

  // ── Generic Key-Value Operations ──

  public getItem(key: string): string | null {
    if (!this.isNative && this.isMemoryOnlyAuthKey(key)) {
      return memoryCache.get(key) || null;
    }
    if (this.isBrowser) {
      try {
        const val = window.localStorage.getItem(key);
        if (val !== null) {
          memoryCache.set(key, val);
          return val;
        } else {
          memoryCache.delete(key);
          return null;
        }
      } catch {
        return memoryCache.get(key) || null;
      }
    }
    return memoryCache.get(key) || null;
  }

  public setItem(key: string, value: string): void {
    this.dirtyKeys.add(key);
    memoryCache.set(key, value);
    if (!this.isNative && this.isMemoryOnlyAuthKey(key)) {
      if (this.isBrowser) {
        try {
          window.localStorage.removeItem(key);
        } catch {
          // Ignore storage error
        }
      }
      return;
    }
    if (this.isBrowser) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        console.warn(`[StorageService] Failed to set ${key} in localStorage:`, e);
      }
    }
    if (this.isNative) {
      Preferences.set({ key, value }).catch((e) => {
        console.warn(`[StorageService] Failed to set ${key} in Preferences:`, e);
      });
    }
  }

  public removeItem(key: string): void {
    this.dirtyKeys.add(key);
    memoryCache.delete(key);
    if (this.isBrowser) {
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        console.warn(`[StorageService] Failed to remove ${key} from localStorage:`, e);
      }
    }
    if (this.isNative) {
      Preferences.remove({ key }).catch((e) => {
        console.warn(`[StorageService] Failed to remove ${key} from Preferences:`, e);
      });
    }
  }

  // ── Token Management ──

  public getAccessToken(): string | null {
    if (!this.isNative) {
      return memoryCache.get(STORAGE_KEYS.TOKEN) || null;
    }
    return this.getItem(STORAGE_KEYS.TOKEN);
  }

  public setAccessToken(token: string): void {
    if (!this.isNative) {
      memoryCache.set(STORAGE_KEYS.TOKEN, token);
      if (this.isBrowser) {
        try {
          window.localStorage.removeItem(STORAGE_KEYS.TOKEN);
        } catch {
          // Ignore storage error
        }
      }
      return;
    }
    this.setItem(STORAGE_KEYS.TOKEN, token);
  }

  public removeAccessToken(): void {
    this.removeItem(STORAGE_KEYS.TOKEN);
  }

  public isNativeApp(): boolean {
    return this.isNative;
  }

  public getRefreshToken(): string | null {
    if (!this.isNative) {
      // On web, refresh tokens live exclusively in HttpOnly cookies
      return null;
    }
    return memoryCache.get(STORAGE_KEYS.REFRESH_TOKEN) || null;
  }

  public setRefreshToken(token: string): void {
    if (!this.isNative) {
      // On web, ensure refresh tokens are never persisted to localStorage
      memoryCache.delete(STORAGE_KEYS.REFRESH_TOKEN);
      if (this.isBrowser) {
        try {
          window.localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
        } catch {
          // Ignore storage error
        }
      }
      return;
    }

    this.dirtyKeys.add(STORAGE_KEYS.REFRESH_TOKEN);
    memoryCache.set(STORAGE_KEYS.REFRESH_TOKEN, token);
    Preferences.set({ key: STORAGE_KEYS.REFRESH_TOKEN, value: token }).catch((e) => {
      console.warn(`[StorageService] Failed to set ${STORAGE_KEYS.REFRESH_TOKEN} in Preferences:`, e);
    });
  }

  public removeRefreshToken(): void {
    this.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
  }

  public getSessionExpiresAt(): string | null {
    return this.getItem(STORAGE_KEYS.SESSION_EXPIRES_AT);
  }

  public setSessionExpiresAt(expiresAt: string): void {
    this.setItem(STORAGE_KEYS.SESSION_EXPIRES_AT, expiresAt);
  }

  public removeSessionExpiresAt(): void {
    this.removeItem(STORAGE_KEYS.SESSION_EXPIRES_AT);
  }

  /** Checks if the current stored access token is expired or within buffer seconds of expiry */
  public isAccessTokenExpired(bufferSeconds = 30): boolean {
    const token = this.getAccessToken();
    if (!token) return true;
    try {
      const parts = token.split('.');
      if (parts.length < 2) return true;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (!payload.exp) return false;
      return Date.now() >= (payload.exp - bufferSeconds) * 1000;
    } catch {
      return true;
    }
  }

  /** Clear all session authentication tokens safely */
  public clearAuth(): void {
    this.removeAccessToken();
    this.removeRefreshToken();
    this.removeSessionExpiresAt();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('zeitnah:auth:logout'));
    }
  }

  // ── Canonical Device Identification ──

  /**
   * Resolves or generates a persistent device UUID.
   * Ensures the exact same device ID persists across reboots, tab refreshes,
   * and mobile WebView lifecycles.
   */
  public async getDeviceId(): Promise<string> {
    if (this.isNative) {
      await this.ready();
    }
    let deviceId = this.getItem(STORAGE_KEYS.DEVICE_ID);
    if (deviceId && deviceId.trim()) {
      return deviceId.trim();
    }

    if (this.isNative) {
      try {
        const { value } = await Preferences.get({ key: STORAGE_KEYS.DEVICE_ID });
        if (value && value.trim()) {
          memoryCache.set(STORAGE_KEYS.DEVICE_ID, value.trim());
          return value.trim();
        }
      } catch (e) {
        console.warn('[StorageService] Error reading deviceId from Preferences:', e);
      }
    }

    // Fallback: Generate stable SHA-256 device identifier
    try {
      const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown-ua';
      const screenRes = typeof window !== 'undefined' && window.screen
        ? `${window.screen.width}x${window.screen.height}`
        : '0x0';
      const timezone = typeof Intl !== 'undefined'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : 'UTC';
      const language = typeof navigator !== 'undefined' ? navigator.language : 'en';
      const entropy = Math.random().toString(36).substring(2, 10);

      const rawString = `${userAgent}:::${screenRes}:::${timezone}:::${language}:::${entropy}:::${Date.now()}`;

      if (typeof crypto !== 'undefined' && crypto.subtle) {
        const msgBuffer = new TextEncoder().encode(rawString);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
        deviceId = `dev_${hashHex.substring(0, 16)}`;
      } else {
        deviceId = `dev_${Math.random().toString(36).substring(2, 10)}${Date.now().toString(36)}`;
      }
    } catch {
      deviceId = `dev_${Math.random().toString(36).substring(2, 10)}${Date.now().toString(36)}`;
    }

    this.setItem(STORAGE_KEYS.DEVICE_ID, deviceId);
    return deviceId;
  }

  public setDeviceId(id: string): void {
    this.setItem(STORAGE_KEYS.DEVICE_ID, id);
  }

  /**
   * Retrieves high-fidelity device fingerprint metadata for backend telemetry
   */
  public getBrowserFingerprint(): BrowserFingerprint {
    if (typeof window === 'undefined') {
      return {
        userAgent: 'SSR',
        language: 'en',
        platform: 'Server',
        screenResolution: '0x0',
        timezone: 'UTC',
      };
    }

    return {
      userAgent: navigator.userAgent,
      language: navigator.language,
      platform: navigator.platform || 'Unknown',
      screenResolution: `${window.screen.width}x${window.screen.height}`,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
}

export const storage = new StorageService();
export default storage;

// Canonical device helpers exported for backward compatibility
export const getDeviceId = () => storage.getDeviceId();
export const getPersistentDeviceId = () => storage.getDeviceId();
export const getBrowserFingerprint = () => storage.getBrowserFingerprint();
