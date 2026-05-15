/**
 * directus-timeouts — opinionated timeout, retry, and backoff helpers for Directus clients.
 *
 * Default tiers are tuned for real-world Directus API latency under load:
 *   fast      8s  — single record fetches, simple filters
 *   standard 15s  — most reads
 *   heavy    25s  — complex filters, deep relations, exports
 *   critical 45s  — file uploads, batch writes, must-succeed paths
 */

export type TimeoutTier = "fast" | "standard" | "heavy" | "critical";

export const DEFAULT_TIMEOUTS: Record<TimeoutTier, number> = {
  fast: 8_000,
  standard: 15_000,
  heavy: 25_000,
  critical: 45_000,
};

export const DEFAULT_RETRY = {
  maxAttempts: 3,
  baseDelayMs: 1_000,
  exponentialBackoff: true,
  /** Add up to ±20% jitter so retries from many clients don't synchronize. */
  jitter: 0.2,
} as const;

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  exponentialBackoff?: boolean;
  jitter?: number;
}

export function getTimeout(tier: TimeoutTier = "standard", overrides?: Partial<Record<TimeoutTier, number>>): number {
  return overrides?.[tier] ?? DEFAULT_TIMEOUTS[tier];
}

export function backoffDelay(attempt: number, options: RetryOptions = {}): number {
  const base = options.baseDelayMs ?? DEFAULT_RETRY.baseDelayMs;
  const exp = options.exponentialBackoff ?? DEFAULT_RETRY.exponentialBackoff;
  const jitter = options.jitter ?? DEFAULT_RETRY.jitter;
  const raw = exp ? base * 2 ** (attempt - 1) : base;
  const jitterAmount = raw * jitter * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(raw + jitterAmount));
}

export function isRetryableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as {
    code?: string;
    message?: string;
    name?: string;
    response?: { status?: number };
    status?: number;
  };
  if (e.name === "AbortError") return true;
  if (e.code === "ECONNABORTED" || e.code === "ECONNRESET" || e.code === "ETIMEDOUT") return true;
  if (e.message && /timeout|network|fetch failed/i.test(e.message)) return true;
  const status = e.response?.status ?? e.status;
  if (typeof status === "number" && (status === 429 || (status >= 500 && status < 600))) return true;
  return false;
}

/**
 * Run an async operation with retries and exponential backoff.
 * Use this around any Directus SDK call to make it resilient.
 *
 * @example
 * const items = await withRetry(() => directus.request(readItems("posts")));
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions & { onRetry?: (error: unknown, attempt: number) => void } = {},
): Promise<T> {
  const max = options.maxAttempts ?? DEFAULT_RETRY.maxAttempts;
  let lastError: unknown;
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === max || !isRetryableError(error)) throw error;
      options.onRetry?.(error, attempt);
      await new Promise((r) => setTimeout(r, backoffDelay(attempt, options)));
    }
  }
  throw lastError;
}

/**
 * `fetch` wrapper that enforces a timeout for a chosen tier.
 * Returns a function compatible with `globalThis.fetch` — drop it into the Directus SDK:
 *
 *   const directus = createDirectus(URL).with(rest({ fetch: tieredFetch("standard") }));
 */
export function tieredFetch(
  tier: TimeoutTier = "standard",
  options: { overrides?: Partial<Record<TimeoutTier, number>>; baseFetch?: typeof fetch } = {},
): typeof fetch {
  const baseFetch = options.baseFetch ?? globalThis.fetch;
  const timeout = getTimeout(tier, options.overrides);
  return (async (input, init) => {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeout);
    try {
      return await baseFetch(input, { ...init, signal: init?.signal ?? controller.signal });
    } finally {
      clearTimeout(t);
    }
  }) as typeof fetch;
}

/**
 * Axios-compatible config builder for users still on axios-based Directus clients.
 */
export function createAxiosConfig(
  tier: TimeoutTier = "standard",
  additionalHeaders: Record<string, string> = {},
): { timeout: number; headers: Record<string, string> } {
  return {
    timeout: getTimeout(tier),
    headers: { "Content-Type": "application/json", ...additionalHeaders },
  };
}
