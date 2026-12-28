import {
  GamiAuthenticationError,
  GamiAuthorizationError,
  GamiError,
  GamiNetworkError,
  GamiNotFoundError,
  GamiRateLimitError,
  GamiServerError,
  GamiValidationError,
  sanitizeMessage,
} from './errors.js';
import type { GamiConfig, RetryConfig } from './types.js';

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Idempotency key to forward (reused identically across retry attempts) */
  idempotencyKey?: string;
  /** Optional AbortSignal to cancel the request (and any pending retries). */
  signal?: AbortSignal;
  /** Explicitly allow retrying non-idempotent POST/PATCH/DELETE requests without an idempotencyKey. */
  retryUnsafe?: boolean;
}

/** Paths for public resources, which use the key's project when no ID is given. */
export function projectPath(projectId: string | undefined, path: string): string {
  return projectId ? `/api/projects/${encodeURIComponent(projectId)}${path}` : `/v1${path}`;
}

/**
 * Node 18-compatible replacement for `AbortSignal.any(...)` with deterministic listener cleanup.
 */
function linkAbortSignals(
  timeoutSignal: AbortSignal,
  callerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  if (!callerSignal) {
    return { signal: timeoutSignal, cleanup: () => undefined };
  }

  const combined = new AbortController();
  const abortFrom = (source: AbortSignal) => {
    if (!combined.signal.aborted) {
      combined.abort(source.reason);
    }
  };

  if (timeoutSignal.aborted) {
    abortFrom(timeoutSignal);
    return { signal: combined.signal, cleanup: () => undefined };
  }
  if (callerSignal.aborted) {
    abortFrom(callerSignal);
    return { signal: combined.signal, cleanup: () => undefined };
  }

  const onTimeoutAbort = () => abortFrom(timeoutSignal);
  const onCallerAbort = () => abortFrom(callerSignal);
  timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });

  return {
    signal: combined.signal,
    cleanup: () => {
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
      callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
}

export class HttpClient {
  private readonly apiKeyHeaders: Record<string, string> | null = null;
  private currentEndUserToken: string | null = null;
  private readonly getEndUserToken?: () => Promise<string> | string;
  private readonly onAuthError?: (error: Error) => void;
  private refreshingToken: Promise<string> | null = null;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly customHeaders: Record<string, string>;
  private readonly retryConfig: Required<RetryConfig>;

  constructor(config: GamiConfig) {
    if (config.apiKey && typeof window !== 'undefined' && !config.dangerouslyAllowBrowser) {
      throw new GamiAuthenticationError(
        'API keys must stay on your server. Create an end-user token on your backend and pass it as endUserToken.'
      );
    }

    if (config.apiKey) {
      this.apiKeyHeaders = { 'x-api-key': config.apiKey.trim() };
    } else if (config.endUserToken || config.getEndUserToken) {
      this.currentEndUserToken = config.endUserToken ? config.endUserToken.trim() : null;
      this.getEndUserToken = config.getEndUserToken;
      this.onAuthError = config.onAuthError;
    } else {
      throw new GamiAuthenticationError(
        'Gami SDK client requires an apiKey, endUserToken, or getEndUserToken. Provide one in GamiConfig.'
      );
    }

    // Default base URL is configurable and strip trailing slash
    const base = config.baseUrl || 'http://localhost:3001';
    this.baseUrl = base.replace(/\/+$/, '');
    this.timeout = config.timeout ?? 10000;
    this.customHeaders = { ...(config.locale ? { 'Accept-Language': config.locale } : {}), ...(config.headers || {}) };

    this.retryConfig = {
      maxRetries: config.retry?.maxRetries ?? 3,
      initialDelayMs: config.retry?.initialDelayMs ?? 300,
      maxDelayMs: config.retry?.maxDelayMs ?? 3000,
    };
  }

  public get canRefreshToken(): boolean {
    return Boolean(this.getEndUserToken);
  }

  /** Deduplicates concurrent end-user token refreshes and updates the active bearer token. */
  public async refreshToken(): Promise<string | null> {
    if (!this.getEndUserToken) return null;
    if (!this.refreshingToken) {
      this.refreshingToken = Promise.resolve()
        .then(() => this.getEndUserToken!())
        .then((next) => {
          const trimmed = next?.trim();
          if (!trimmed) throw new GamiAuthenticationError('getEndUserToken returned an empty token.');
          this.currentEndUserToken = trimmed;
          return trimmed;
        })
        .catch((err: unknown) => {
          const authErr = err instanceof Error ? err : new GamiAuthenticationError(String(err));
          this.onAuthError?.(authErr);
          throw authErr;
        })
        .finally(() => {
          this.refreshingToken = null;
        });
    }
    return this.refreshingToken;
  }

  private async resolveCredentialHeaders(): Promise<Record<string, string>> {
    if (this.apiKeyHeaders) return this.apiKeyHeaders;
    if (!this.currentEndUserToken && this.getEndUserToken) {
      await this.refreshToken();
    }
    return this.currentEndUserToken ? { Authorization: `Bearer ${this.currentEndUserToken}` } : {};
  }

  /**
   * Helper to format URL with query parameters
   */
  private buildUrl(path: string, query?: HttpRequestOptions['query']): string {
    const relativePath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${relativePath}`);

    if (query) {
      Object.entries(query).forEach(([key, val]) => {
        if (val !== undefined && val !== null) {
          url.searchParams.append(key, String(val));
        }
      });
    }

    return url.toString();
  }

  /**
   * Opens a long-lived response, such as a server-sent events stream. Unlike `request`, it does not
   * time out or retry, because the caller decides when to stop. Pass `signal` to cancel it.
   */
  public async openStream(path: string, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> {
    const credentials = await this.resolveCredentialHeaders();
    return fetch(this.buildUrl(path), {
      method: 'GET',
      signal: init.signal,
      headers: { Accept: 'text/event-stream', ...credentials, ...this.customHeaders, ...init.headers },
    });
  }

  /**
   * Safe sleep function for exponential backoff retries (cancellable via AbortSignal).
   */
  private async delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('Request aborted');
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Request aborted'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Determines if an error/status code is transient and eligible for retry.
   */
  private isTransient(status?: number): boolean {
    if (!status) return true; // Network errors / timeouts
    return [408, 429, 500, 502, 503, 504].includes(status);
  }

  private isSafeToRetry(method: string, options: HttpRequestOptions): boolean {
    if (options.retryUnsafe) return true;
    if (options.idempotencyKey) return true;
    return method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || method === 'PUT';
  }

  private computeRetryDelayMs(attempt: number, retryAfterSeconds?: number): number | null {
    if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      const requestedMs = retryAfterSeconds * 1000;
      if (requestedMs > this.retryConfig.maxDelayMs) {
        return null;
      }
      return Math.round(requestedMs + Math.random() * 100);
    }
    const base = Math.min(
      this.retryConfig.maxDelayMs,
      this.retryConfig.initialDelayMs * Math.pow(2, attempt - 1)
    );
    // Equal jitter: between 50% and 100% of the exponential cap to avoid synchronized retry storms
    return Math.max(1, Math.round(base * (0.5 + Math.random() * 0.5)));
  }

  /**
   * Executes HTTP request with transient retry logic, reusing the same idempotency key across attempts.
   */
  public async request<T>(options: HttpRequestOptions): Promise<T> {
    const url = this.buildUrl(options.path, options.query);
    const method = (options.method || 'GET').toUpperCase();

    const baseHeaders: Record<string, string> = {
      Accept: 'application/json',
      ...this.customHeaders,
      ...options.headers,
    };

    if (options.body !== undefined && !baseHeaders['Content-Type']) {
      baseHeaders['Content-Type'] = 'application/json';
    }

    if (options.idempotencyKey) {
      baseHeaders['Idempotency-Key'] = options.idempotencyKey;
    }

    const bodyData = options.body ? JSON.stringify(options.body) : undefined;
    const maxAttempts = Math.max(1, this.retryConfig.maxRetries + 1);
    const safeToRetry = this.isSafeToRetry(method, options);

    let lastError: Error | null = null;
    let refreshedAfter401 = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (options.signal?.aborted) {
        throw new GamiNetworkError('Request was aborted by caller', { details: options.signal.reason });
      }

      const credentials = await this.resolveCredentialHeaders();
      const headers = { ...credentials, ...baseHeaders };

      const timeoutController = new AbortController();
      const timeoutId = setTimeout(() => timeoutController.abort(), this.timeout);
      const { signal, cleanup: cleanupSignals } = linkAbortSignals(
        timeoutController.signal,
        options.signal
      );

      try {
        const response = await fetch(url, {
          method,
          headers,
          body: bodyData,
          signal,
        });

        clearTimeout(timeoutId);

        // Handle success (2xx)
        if (response.ok) {
          const text = await response.text();
          if (!text || text.trim() === '') {
            return {} as T;
          }
          try {
            return JSON.parse(text) as T;
          } catch {
            return text as unknown as T;
          }
        }

        // Transparent end-user token refresh on 401 (once per request)
        if (response.status === 401 && this.getEndUserToken && !refreshedAfter401) {
          refreshedAfter401 = true;
          await response.body?.cancel().catch(() => undefined);
          await this.refreshToken();
          attempt -= 1;
          continue;
        }

        // Parse Error Response Body
        let errorData: {
          error?: string | { code?: string; message?: string; requestId?: string; details?: unknown };
          message?: string;
          code?: string;
          details?: unknown;
        } = {};
        try {
          const errText = await response.text();
          if (errText) {
            errorData = JSON.parse(errText);
          }
        } catch {
          // Non-JSON response
        }

        const nestedObj =
          typeof errorData.error === 'object' && errorData.error !== null ? errorData.error : undefined;

        const requestId =
          response.headers.get('x-request-id') ||
          response.headers.get('request-id') ||
          nestedObj?.requestId ||
          undefined;

        const errorCode = nestedObj?.code || errorData.code;

        const rawMsg =
          nestedObj?.message ||
          errorData.message ||
          (typeof errorData.error === 'string' ? errorData.error : undefined) ||
          `HTTP request failed with status ${response.status}`;
        const cleanMsg = sanitizeMessage(rawMsg);

        const details = nestedObj?.details !== undefined ? nestedObj.details : errorData.details;

        // Map HTTP Status to Typed SDK Error Class
        let sdkError: GamiError;
        if (response.status === 401) {
          sdkError = new GamiAuthenticationError(cleanMsg, {
            requestId,
            code: errorCode || 'UNAUTHORIZED',
            details,
          });
        } else if (response.status === 403) {
          sdkError = new GamiAuthorizationError(cleanMsg, {
            requestId,
            code: errorCode || 'FORBIDDEN',
            details,
          });
        } else if (response.status === 404) {
          sdkError = new GamiNotFoundError(cleanMsg, {
            requestId,
            code: errorCode || 'NOT_FOUND',
            details,
          });
        } else if (response.status === 400 || response.status === 422) {
          sdkError = new GamiValidationError(cleanMsg, {
            status: response.status,
            requestId,
            code: errorCode || 'BAD_REQUEST',
            details,
          });
        } else if (response.status === 429) {
          const retryHeader = response.headers.get('retry-after');
          const retrySecs = retryHeader ? parseInt(retryHeader, 10) : undefined;
          sdkError = new GamiRateLimitError(cleanMsg, {
            requestId,
            code: errorCode || 'TOO_MANY_REQUESTS',
            details,
            retryAfterSeconds: isNaN(retrySecs!) ? undefined : retrySecs,
          });
        } else if (response.status >= 500) {
          sdkError = new GamiServerError(cleanMsg, {
            status: response.status,
            requestId,
            code: errorCode || 'INTERNAL_SERVER_ERROR',
            details,
          });
        } else {
          sdkError = new GamiError(cleanMsg, {
            status: response.status,
            requestId,
            code: errorCode,
            details,
          });
        }

        // Check if transient, safe to retry & retries remaining
        if (safeToRetry && this.isTransient(response.status) && attempt < maxAttempts) {
          const retryAfterSecs = sdkError instanceof GamiRateLimitError ? sdkError.retryAfterSeconds : undefined;
          const backoff = this.computeRetryDelayMs(attempt, retryAfterSecs);
          if (backoff !== null) {
            lastError = sdkError;
            await this.delay(backoff, options.signal);
            continue;
          }
        }

        throw sdkError;
      } catch (err: unknown) {
        clearTimeout(timeoutId);

        if (options.signal?.aborted) {
          throw new GamiNetworkError('Request was aborted by caller', { details: err });
        }

        // If it's already an instance of GamiError, check retry eligibility or rethrow
        if (err instanceof GamiError) {
          if (safeToRetry && this.isTransient(err.status) && attempt < maxAttempts) {
            const retryAfterSecs = err instanceof GamiRateLimitError ? err.retryAfterSeconds : undefined;
            const backoff = this.computeRetryDelayMs(attempt, retryAfterSecs);
            if (backoff !== null) {
              lastError = err;
              await this.delay(backoff, options.signal);
              continue;
            }
          }
          throw err;
        }

        // Handle network/abort/fetch errors
        const isAbort = (err as Error)?.name === 'AbortError';
        const msg = isAbort
          ? `Request timed out after ${this.timeout}ms`
          : (err as Error)?.message || 'Failed to connect to Gami API server';

        const netError = new GamiNetworkError(sanitizeMessage(msg), { details: err });

        if (safeToRetry && attempt < maxAttempts) {
          const backoff = this.computeRetryDelayMs(attempt);
          if (backoff !== null) {
            lastError = netError;
            await this.delay(backoff, options.signal);
            continue;
          }
        }

        throw netError;
      } finally {
        clearTimeout(timeoutId);
        cleanupSignals();
      }
    }

    throw lastError || new GamiNetworkError('Request failed after max retries');
  }
}
