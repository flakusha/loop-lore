/**
 * Tests for utils/safe-fetch/fetch.ts — safeFetch wrapper
 *
 * Uses a mocked global fetch to exercise timeout, size limits, JSON
 * handling, auth header injection, and 401 behavior without network.
 */
import { afterEach, describe, expect, mock, test, } from "bun:test";
import { DEFAULT_MAX_SIZE, DEFAULT_TIMEOUT, } from "./constants";
import { errorDetail, readTextCapped, safeFetch, } from "./fetch";

const originalFetch = globalThis.fetch;

type FetchUrl = string | URL | Request;

/**
 * Run fn with globalThis.fetch swapped for handler (codebase mock-fetch pattern).
 * @param handler
 * @param fn
 */
async function withMockFetch(
  handler: (url: FetchUrl, init?: RequestInit,) => Response | Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  (globalThis as Record<string, unknown>).fetch = handler;
  try {
    return await fn();
  } finally {
    (globalThis as Record<string, unknown>).fetch = originalFetch;
  }
}

/** */
function abortError(): Error {
  return new DOMException("Aborted", "AbortError",);
}

/** fetch stub that rejects with AbortError when the request signal aborts. */
function neverResolvingFetch(): typeof fetch {
  return mock((_url: FetchUrl, init?: RequestInit,) =>
    new Promise((_resolve, reject,) => {
      init?.signal?.addEventListener("abort", () => reject(abortError(),), { once: true, },);
    },)
  ) as unknown as typeof fetch;
}

/**
 * @param payload
 * @param status
 * @param headers
 */
function jsonFetch(payload: unknown, status = 200, headers?: Record<string, string>,): typeof fetch {
  return mock(() => Response.json(payload, { status, headers, },)) as unknown as typeof fetch;
}

afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = originalFetch;
},);

describe("safeFetch — success paths", () => {
  test("parses JSON body by default", async () => {
    await withMockFetch(jsonFetch({ hello: "world", },), async () => {
      const result = await safeFetch<{ hello: string }>("https://example.com/api",);
      expect(result.ok,).toBe(true,);
      if (result.ok) {
        expect(result.data,).toEqual({ hello: "world", },);
        expect(result.status,).toBe(200,);
      }
    },);
  });

  test("returns raw text when parseJson is false", async () => {
    await withMockFetch(mock(() => new Response("plain text", { status: 200, },)), async () => {
      const result = await safeFetch<string>("https://example.com/raw", { parseJson: false, },);
      expect(result.ok,).toBe(true,);
      if (result.ok) { expect(result.data,).toBe("plain text",); }
    },);
  });

  test("returns HTTP error result for non-2xx", async () => {
    await withMockFetch(jsonFetch({ error: "boom", }, 500,), async () => {
      const result = await safeFetch("https://example.com/api",);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.status,).toBe(500,);
        expect(result.error.message,).toContain("HTTP 500",);
      }
    },);
  });
});

describe("safeFetch — failed responses", () => {
  test("carries the failed response's body when the caller asked for it", async () => {
    await withMockFetch(jsonFetch({ error: "already decided", }, 409,), async () => {
      const result = await safeFetch("https://example.com/api", { includeErrorBody: true, },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        const failure = result.error as Error & { body?: unknown };
        // The body came back parsed, so the caller can show the server's own
        // reason instead of a bare status line.
        expect(failure.body,).toEqual({ error: "already decided", },);
      }
    },);
  });

  test("keeps a plain-text body as text", async () => {
    await withMockFetch(
      mock(() =>
        new Response("upstream is down", { status: 502, headers: { "content-type": "text/plain", }, },)
      ) as unknown as typeof fetch,
      async () => {
        const result = await safeFetch("https://example.com/api", { includeErrorBody: true, },);
        expect(result.ok,).toBe(false,);
        if (!result.ok) {
          const failure = result.error as Error & { body?: unknown };
          expect(failure.body,).toBe("upstream is down",);
        }
      },
    );
  });

  test("reads no body unless the caller asked for it", async () => {
    await withMockFetch(jsonFetch({ error: "already decided", }, 409,), async () => {
      const result = await safeFetch("https://example.com/api",);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        const failure = result.error as Error & { body?: unknown };
        expect(failure.body,).toBeUndefined();
      }
    },);
  });
});

describe("safeFetch — 401 handling", () => {
  test("calls onAuthError and returns Unauthorized by default", async () => {
    const onAuthError = mock(() => {},);
    await withMockFetch(jsonFetch({}, 401,), async () => {
      const result = await safeFetch("https://example.com/api", { onAuthError, },);
      expect(onAuthError,).toHaveBeenCalledTimes(1,);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.status,).toBe(401,);
        expect(result.error.message,).toBe("Unauthorized",);
      }
    },);
  });

  test("does not call onAuthError when handle401 is false", async () => {
    const onAuthError = mock(() => {},);
    await withMockFetch(jsonFetch({}, 401,), async () => {
      const result = await safeFetch("https://example.com/api", { handle401: false, onAuthError, },);
      expect(onAuthError,).not.toHaveBeenCalled();
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toContain("HTTP 401",); }
    },);
  });
});

describe("safeFetch — size limits", () => {
  test("rejects response when content-length exceeds maxSize", async () => {
    await withMockFetch(jsonFetch({ big: "x", }, 200, { "content-length": "99999999", },), async () => {
      const result = await safeFetch("https://example.com/api", { maxSize: 100, },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.error.message,).toContain("Response too large",);
        expect(result.error.message,).toContain("99999999",);
        expect(result.status,).toBe(200,);
      }
    },);
  });

  test("rejects response when body text exceeds maxSize without content-length", async () => {
    await withMockFetch(mock(() => new Response("x".repeat(500,), { status: 200, },)), async () => {
      const result = await safeFetch("https://example.com/api", { maxSize: 100, },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toContain("Response body too large",); }
    },);
  });

  test("accepts response within maxSize", async () => {
    await withMockFetch(mock(() => new Response("x".repeat(50,), { status: 200, },)), async () => {
      const result = await safeFetch("https://example.com/api", { maxSize: 100, parseJson: false, },);
      expect(result.ok,).toBe(true,);
    },);
  });

  test("rejects a chunked oversized body without fully buffering it", async () => {
    // Four 100-byte chunks stream in; the cap is 150 bytes. A body that was
    // buffered in full would pull all four chunks; the incremental cap must
    // cancel the stream after the second.
    let pulled = 0;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller,) {
        pulled++;
        controller.enqueue(encoder.encode("y".repeat(100,),),);
        if (pulled >= 4) { controller.close(); }
      },
    },);

    await withMockFetch(
      mock(() => new Response(stream, { status: 200, headers: { "Content-Type": "application/json", }, },)),
      async () => {
        const result = await safeFetch("https://example.com/big", { maxSize: 150, },);
        expect(result.ok,).toBe(false,);
        if (!result.ok) { expect(result.error.message,).toContain("Response body too large",); }
        expect(pulled,).toBeLessThan(4,);
      },
    );
  });
});

describe("safeFetch — timeout and abort", () => {
  test("times out and reports timeout error", async () => {
    await withMockFetch(neverResolvingFetch(), async () => {
      const result = await safeFetch("https://example.com/slow", { timeout: 20, },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toBe("Request timed out after 20ms",); }
    },);
  });

  test("external abort surfaces as an abort, not a timeout (N20)", async () => {
    const controller = new AbortController();
    const promise = withMockFetch(neverResolvingFetch(), async () => {
      const result = await safeFetch("https://example.com/slow", {
        timeout: 5000,
        signal: controller.signal,
      },);

      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toBe("Request aborted",); }
    },);

    setTimeout(() => controller.abort(), 10,);
    await promise;
  });

  test("propagates network errors", async () => {
    await withMockFetch(mock(() => Promise.reject(new Error("socket hang up",),)), async () => {
      const result = await safeFetch("https://example.com/api",);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toBe("socket hang up",); }
    },);
  });
});

describe("safeFetch — streaming", () => {
  test("returns the live Response with unconsumed body when stream is true", async () => {
    let enqueued = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller,) {
        if (!enqueued) {
          enqueued = true;
          controller.enqueue(new TextEncoder().encode("chunk",),);
        } else {
          controller.close();
        }
      },
    },);

    await withMockFetch(
      mock(() => new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream", }, },)),
      async () => {
        const result = await safeFetch<Response>("https://example.com/stream", { stream: true, },);
        expect(result.ok,).toBe(true,);
        if (result.ok) {
          expect(result.data,).toBeInstanceOf(Response,);
          // Body must still be consumable: proves response.text() was never called.
          const reader = (result.data as Response).body!.getReader();
          const { value, } = await reader.read();
          expect(new TextDecoder().decode(value,),).toBe("chunk",);
        }
      },
    );
  });

  test("resolves immediately for a never-ending stream (no timeout armed)", async () => {
    const neverEnding = new ReadableStream<Uint8Array>({ pull: () => {}, },);
    await withMockFetch(
      mock(() => new Response(neverEnding, { status: 200, },)),
      async () => {
        const result = await safeFetch<Response>("https://example.com/stream", {
          stream: true,
          timeout: 1,
        },);

        // If a timeout were armed, safeFetch would never resolve against a body
        // that stays open. It returns the unread Response immediately.
        expect(result.ok,).toBe(true,);
      },
    );
  });

  test("stream mode ignores content-length size guard (caller owns size limits)", async () => {
    // A large download legitimately exceeds maxSize; the guard is a buffering
    // limit, meaningless when the body is handed back unconsumed.
    const stream = new ReadableStream<Uint8Array>({ pull: () => {}, },);
    await withMockFetch(
      mock(() =>
        new Response(stream, {
          status: 200,
          headers: { "Content-Length": String(20 * 1024 * 1024,), },
        },)
      ),
      async () => {
        const result = await safeFetch<Response>("https://example.com/big", {
          stream: true,
          maxSize: 1024,
        },);

        expect(result.ok,).toBe(true,);
        if (result.ok) {
          expect((result.data as Response).body,).not.toBeNull();
        }
      },
    );
  });
});

describe("safeFetch — request body serialization", () => {
  test("passes string bodies through without double serialization", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", { body: "raw-string", },);
        expect(captured?.body,).toBe("raw-string",);
      },
    );
  });

  test("JSON-stringifies object bodies and sets Content-Type", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", { body: { a: 1, }, },);
        expect(captured?.body,).toBe('{"a":1}',);
        expect(new Headers(captured?.headers,).get("Content-Type",),).toBe("application/json",);
      },
    );
  });

  test("preserves caller Content-Type over auto-set", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", {
          body: { a: 1, },
          headers: { "Content-Type": "application/x-ndjson", },
        },);

        expect(new Headers(captured?.headers,).get("Content-Type",),).toBe("application/x-ndjson",);
      },
    );
  });

  test("sets Content-Type for string bodies too (any serialized body)", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", { body: "raw-string", },);
        expect(new Headers(captured?.headers,).get("Content-Type",),).toBe("application/json",);
      },
    );
  });

  test("does not set Content-Type when there is no body", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api",);
        expect(new Headers(captured?.headers,).get("Content-Type",),).toBeNull();
      },
    );
  });

  test("returns serialization failure for circular bodies", async () => {
    await withMockFetch(jsonFetch({},), async () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const result = await safeFetch("https://example.com/api", { body: circular, },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.message,).toBe("body serialization failed",); }
    },);
  });
});

describe("safeFetch — auth header injection", () => {
  test("injects CSRF and session token headers", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", {
          auth: { csrfToken: "csrf-123", sessionToken: "sess-456", },
        },);

        const headers = new Headers(captured?.headers,);
        expect(headers.get("X-CSRF-Token",),).toBe("csrf-123",);
        expect(headers.get("Authorization",),).toBe("Bearer sess-456",);
      },
    );
  });

  test("authorization takes precedence over sessionToken", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", {
          auth: { sessionToken: "sess-456", authorization: "Bearer custom", },
        },);

        expect(new Headers(captured?.headers,).get("Authorization",),).toBe("Bearer custom",);
      },
    );
  });

  test("merges custom headers with auth headers", async () => {
    let captured: RequestInit | undefined;
    await withMockFetch(
      mock((_url: FetchUrl, init?: RequestInit,) => {
        captured = init;
        return Promise.resolve(Response.json({},),);
      },),
      async () => {
        await safeFetch("https://example.com/api", {
          auth: { csrfToken: "csrf-123", extraHeaders: { "X-Custom": "yes", }, },
          headers: { "X-Other": "no", },
        },);

        const headers = new Headers(captured?.headers,);
        expect(headers.get("X-CSRF-Token",),).toBe("csrf-123",);
        expect(headers.get("X-Custom",),).toBe("yes",);
        expect(headers.get("X-Other",),).toBe("no",);
      },
    );
  });
});

describe("safeFetch — defaults", () => {
  test("uses default timeout and maxSize constants", () => {
    expect(DEFAULT_TIMEOUT,).toBe(30_000,);
    expect(DEFAULT_MAX_SIZE,).toBe(10_485_760,);
  });
});

describe("safeFetch — fetchImpl seam", () => {
  test("routes through the injected impl instead of the global fetch", async () => {
    let globalCalls = 0;
    let capturedUrl: FetchUrl | undefined;
    const stub = (async (url: string | URL | Request, init?: RequestInit,) => {
      capturedUrl = url as FetchUrl;
      expect("fetchImpl" in (init ?? {}),).toBe(false,);
      return Response.json({ hello: "seam", },);
    }) as typeof fetch;

    await withMockFetch(
      mock(() => {
        globalCalls++;
        return Response.json({},);
      },),
      async () => {
        const result = await safeFetch<{ hello: string }>("https://example.com/seam", {
          fetchImpl: stub,
        },);

        expect(result.ok,).toBe(true,);
        if (result.ok) { expect(result.data,).toEqual({ hello: "seam", },); }
      },
    );

    expect(globalCalls,).toBe(0,);
    expect(capturedUrl,).toBe("https://example.com/seam",);
  });

  test("maps impl rejections to error results", async () => {
    const failing = (async (_url: string | URL | Request, _init?: RequestInit,): Promise<Response> => {
      throw new Error("pool down",);
    }) as typeof fetch;

    const result = await safeFetch("https://example.com/seam", {
      fetchImpl: failing,
    },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.message,).toBe("pool down",); }
  });

  test("captures error bodies in stream mode when asked", async () => {
    await withMockFetch(
      mock(() => Response.json({ error: "busy", }, { status: 503, },)),
      async () => {
        const result = await safeFetch<Response>("https://example.com/stream", {
          stream: true,
          includeErrorBody: true,
        },);

        expect(result.ok,).toBe(false,);
        if (!result.ok) {
          expect(result.status,).toBe(503,);
          const body: unknown = "body" in result.error ? result.error.body : undefined;
          expect(body,).toEqual({ error: "busy", },);
        }
      },
    );
  });
});

describe("readTextCapped", () => {
  test("reads a body under the cap", async () => {
    expect(await readTextCapped(new Response("hello",), 10,),).toBe("hello",);
  });

  test("returns null and cancels once the body exceeds the cap", async () => {
    expect(await readTextCapped(new Response("hello",), 3,),).toBeNull();
  });
});

describe("errorDetail — rejection body rendering", () => {
  test("returns string bodies verbatim, stringifies objects, falls back without one", () => {
    expect(errorDetail(Object.assign(new Error("down",), { body: "busy", },), "unknown",),).toBe("busy",);
    expect(
      errorDetail(Object.assign(new Error("down",), { body: { error: "busy", }, },), "unknown",),
    ).toBe(`{"error":"busy"}`,);

    expect(errorDetail(new Error("down",), "unknown",),).toBe("unknown",);
  });
});

describe("safeFetch - redirect policy", () => {
  type CapturedInit = RequestInit | undefined;

  /** Stub that answers like a runtime: "manual" surfaces the 3xx, "follow" lands on the target. */
  function redirectAwareFetch(calls: CapturedInit[],): typeof fetch {
    return mock((url: FetchUrl, init?: RequestInit,) => {
      calls.push(init,);
      if (init?.redirect === "manual") {
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest", }, },);
      }

      if (init?.redirect === "error") { throw new TypeError("unexpected redirect",); }
      return new Response(`final: ${String(url,)}`, { status: 200, },);
    },) as unknown as typeof fetch;
  }

  test("untrusted default does not follow a redirect", async () => {
    const calls: CapturedInit[] = [];
    await withMockFetch(redirectAwareFetch(calls,), async () => {
      const result = await safeFetch<string>("https://attacker.example/redirect", { parseJson: false, },);
      expect(calls[0]?.redirect,).toBe("manual",);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.status,).toBe(302,); }
    },);
  });

  test("an explicit opt-in still follows", async () => {
    const calls: CapturedInit[] = [];
    await withMockFetch(redirectAwareFetch(calls,), async () => {
      const result = await safeFetch<string>("https://trusted.example/redirect", {
        parseJson: false,
        redirect: "follow",
      },);

      expect(calls[0]?.redirect,).toBe("follow",);
      expect(result.ok,).toBe(true,);
      if (result.ok) { expect(result.data,).toBe("final: https://trusted.example/redirect",); }
    },);
  });

  test("an explicit error policy is forwarded", async () => {
    const calls: CapturedInit[] = [];
    await withMockFetch(redirectAwareFetch(calls,), async () => {
      const result = await safeFetch<string>("https://trusted.example/redirect", {
        parseJson: false,
        redirect: "error",
      },);

      expect(calls[0]?.redirect,).toBe("error",);
      expect(result.ok,).toBe(false,);
    },);
  });
});
