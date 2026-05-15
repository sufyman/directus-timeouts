import { describe, expect, it, vi } from "vitest";

import { backoffDelay, getTimeout, isRetryableError, tieredFetch, withRetry } from "../src/index.js";

describe("getTimeout", () => {
  it("returns default tier values", () => {
    expect(getTimeout("fast")).toBe(8_000);
    expect(getTimeout("critical")).toBe(45_000);
  });
  it("honors overrides", () => {
    expect(getTimeout("fast", { fast: 1_000 })).toBe(1_000);
  });
});

describe("isRetryableError", () => {
  it("retries 5xx", () => {
    expect(isRetryableError({ response: { status: 502 } })).toBe(true);
  });
  it("retries 429", () => {
    expect(isRetryableError({ status: 429 })).toBe(true);
  });
  it("does not retry 4xx (other)", () => {
    expect(isRetryableError({ response: { status: 404 } })).toBe(false);
  });
  it("retries ECONNRESET", () => {
    expect(isRetryableError({ code: "ECONNRESET" })).toBe(true);
  });
});

describe("withRetry", () => {
  it("returns result on first try", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    expect(await withRetry(fn)).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries on retryable errors", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce({ code: "ECONNRESET" })
      .mockResolvedValueOnce("ok");
    expect(await withRetry(fn, { baseDelayMs: 1, jitter: 0 })).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable", async () => {
    const fn = vi.fn().mockRejectedValue({ response: { status: 400 } });
    await expect(withRetry(fn)).rejects.toEqual({ response: { status: 400 } });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("backoffDelay", () => {
  it("grows exponentially with no jitter", () => {
    expect(backoffDelay(1, { jitter: 0 })).toBe(1_000);
    expect(backoffDelay(2, { jitter: 0 })).toBe(2_000);
    expect(backoffDelay(3, { jitter: 0 })).toBe(4_000);
  });
});

describe("tieredFetch", () => {
  it("aborts when timeout elapses", async () => {
    const baseFetch = vi.fn(
      (_input: unknown, init: RequestInit | undefined) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    const f = tieredFetch("fast", { overrides: { fast: 5 }, baseFetch });
    await expect(f("https://example.com")).rejects.toThrow("aborted");
  });
});
