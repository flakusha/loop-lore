// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Hugging Bay download protocol: follow the /api/downloads 302 to a signed CDN
 * URL, refresh once on expiry/403, and report completion after local verify.
 */

import { type FetchResult, proxyForUrl, safeFetch, } from "../../utils/safe-fetch";

/** Canonical API origin; the only place listing and download URLs start. */
export const HUGGINGBAY_API_ORIGIN = "https://huggingbay.xyz";

/** Environment variable carrying the optional Hugging Bay API key. */
export const HUGGINGBAY_TOKEN_ENV = "HUGGINGBAY_API_KEY";

const HEADER_TIMEOUT_MS = 30_000;
const HUGGINGBAY_ALLOWED_HOSTS = ["huggingbay.xyz",] as const;

interface OpenOpts {
  token?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface HuggingBayOpenedFile {
  response: Response;
  onVerified?: () => Promise<void>;
}

/** @param host - hostname @returns whether host is Hugging Bay or a subdomain */
export function isAllowedHuggingBayHost(host: string,): boolean {
  const value = host.toLowerCase();
  return HUGGINGBAY_ALLOWED_HOSTS.some((allowed,) => value === allowed || value.endsWith(`.${allowed}`,));
}

function absoluteUrl(url: string,): string {
  return new URL(url, HUGGINGBAY_API_ORIGIN,).toString();
}

async function openSignedStreamRefresh(
  completionUrl: string,
  opts: OpenOpts,
): Promise<{ ok: true; signedUrl: string; completionToken?: string } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS,);
  const hopSignal = opts.signal ? AbortSignal.any([opts.signal, controller.signal,],) : controller.signal;
  let result: FetchResult<Response>;

  try {
    result = await safeFetch<Response>(completionUrl, {
      method: "GET",
      headers: opts.token ? { authorization: `Bearer ${opts.token}`, } : {},
      stream: true,
      redirect: "manual",
      handle401: false,
      signal: hopSignal,
      proxy: proxyForUrl(completionUrl,),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);
  } finally {
    clearTimeout(timer,);
  }

  if (!result.ok && result.status !== undefined && result.status >= 300 && result.status < 400) {
    const location = result.headers?.get("location",);
    if (!location) { return { ok: false, error: "Hugging Bay download redirect missing location", }; }

    const signedUrl = new URL(location, completionUrl,).toString();
    const token = result.headers?.get("x-hugging-bay-completion-token",);
    return { ok: true, signedUrl, ...(token ? { completionToken: token, } : {}), };
  }

  return {
    ok: false,
    error: result.status !== undefined
      ? `Hugging Bay download refresh failed [${result.status}]`
      : "Hugging Bay download refresh failed",
  };
}

async function fetchSignedUrl(url: string, opts: OpenOpts,): Promise<FetchResult<Response>> {
  const signedParsed = new URL(url,);

  if (signedParsed.protocol !== "https:") {
    return { ok: false, error: new Error(`refusing non-https signed download URL ${signedParsed.protocol}`,), };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS,);
  const hopSignal = opts.signal ? AbortSignal.any([opts.signal, controller.signal,],) : controller.signal;

  try {
    return await safeFetch<Response>(url, {
      method: "GET",
      headers: {},
      stream: true,
      redirect: "manual",
      handle401: false,
      signal: hopSignal,
      proxy: proxyForUrl(url,),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);
  } finally {
    clearTimeout(timer,);
  }
}

async function reportCompletion(
  completionUrl: string,
  completionToken: string | undefined,
  opts: OpenOpts,
): Promise<void> {
  // Completion URL is /api/downloads/{id}/{path}; completion POST goes to /api/download-completions/{id}/{path}.
  const parsed = new URL(completionUrl,);
  const marker = "/api/downloads/";

  if (!parsed.pathname.startsWith(marker,)) {
    throw new Error(`unexpected Hugging Bay download URL path: ${parsed.pathname}`,);
  }

  const suffix = parsed.pathname.slice(marker.length,);
  const postUrl = `${HUGGINGBAY_API_ORIGIN}/api/download-completions/${suffix}`;
  const headers: Record<string, string> = opts.token ? { authorization: `Bearer ${opts.token}`, } : {};

  if (completionToken) { headers["x-hugging-bay-completion-token"] = completionToken; }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS,);
  const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal,],) : controller.signal;
  let result: FetchResult<unknown>;

  try {
    result = await safeFetch<unknown>(postUrl, {
      method: "POST",
      headers,
      maxSize: 1024 * 1024,
      timeout: HEADER_TIMEOUT_MS,
      redirect: "manual",
      signal,
      proxy: proxyForUrl(postUrl,),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);
  } finally {
    clearTimeout(timer,);
  }

  if (!result.ok) {
    throw new Error(
      result.status !== undefined
        ? `Hugging Bay completion report failed [${result.status}]`
        : "Hugging Bay completion report failed",
    );
  }
}

/**
 * Open a Hugging Bay file download: resolve the signed CDN URL via the 302
 * download endpoint, then stream the signed URL. Refreshes once on 403.
 * @param downloadUrl - download URL from the plan (absolute or /api/ relative)
 * @param opts - auth/transport
 * @returns the streaming response and a post-verify completion callback
 */
export async function openHuggingBaySignedDownload(
  downloadUrl: string,
  opts: OpenOpts,
): Promise<{ ok: true; opened: HuggingBayOpenedFile } | { ok: false; error: string }> {
  const completionUrl = absoluteUrl(downloadUrl,);
  const parsed = new URL(completionUrl,);

  if (parsed.protocol !== "https:" || !isAllowedHuggingBayHost(parsed.hostname,)) {
    return { ok: false, error: `refusing non-Hugging Bay download host ${parsed.hostname}`, };
  }

  // The download endpoint 302s to a signed CDN URL and returns the completion token.
  let signedUrl: string | undefined;
  let completionToken: string | undefined;
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS,);
    const hopSignal = opts.signal ? AbortSignal.any([opts.signal, controller.signal,],) : controller.signal;
    let result: FetchResult<Response>;

    try {
      result = await safeFetch<Response>(completionUrl, {
        method: "GET",
        headers: opts.token ? { authorization: `Bearer ${opts.token}`, } : {},
        stream: true,
        redirect: "manual",
        handle401: false,
        signal: hopSignal,
        proxy: proxyForUrl(completionUrl,),
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
      },);
    } finally {
      clearTimeout(timer,);
    }

    if (!result.ok) {
      if (result.status !== undefined && result.status >= 300 && result.status < 400) {
        const location = result.headers?.get("location",);
        if (!location) { return { ok: false, error: "Hugging Bay download redirect missing location", }; }

        signedUrl = new URL(location, completionUrl,).toString();
        const token = result.headers?.get("x-hugging-bay-completion-token",);
        if (token) { completionToken = token; }
      } else {
        return {
          ok: false,
          error: result.status !== undefined
            ? `Hugging Bay download failed [${result.status}]`
            : "Hugging Bay download failed",
        };
      }
    } else {
      // No redirect: the endpoint returned the body directly.
      return {
        ok: true,
        opened: { response: result.data, onVerified: () => reportCompletion(completionUrl, completionToken, opts,), },
      };
    }
  }

  // Fetch the signed CDN URL. Refresh once on 403/expiry.
  for (let attempt = 0; attempt < 2; attempt++) {
    let url = signedUrl;

    if (attempt > 0) {
      const refreshed = await openSignedStreamRefresh(completionUrl, opts,);
      if (!refreshed.ok) { return refreshed; }

      url = refreshed.signedUrl;
      if (refreshed.completionToken) { completionToken = refreshed.completionToken; }
    }

    if (!url) { return { ok: false, error: "Hugging Bay download redirect missing location", }; }

    const result = await fetchSignedUrl(url, opts,);

    if (!result.ok) {
      if (attempt === 0 && result.status === 403) { continue; }

      if (result.status !== undefined && result.status >= 300 && result.status < 400) {
        const location = result.headers?.get("location",);
        if (!location) { return { ok: false, error: "signed download redirect missing location", }; }

        const next = new URL(location, url,).toString();
        const r2 = await fetchSignedUrl(next, opts,);
        if (!r2.ok) {
          return {
            ok: false,
            error: r2.status !== undefined
              ? `Hugging Bay signed download failed [${r2.status}]`
              : "Hugging Bay signed download failed",
          };
        }

        return {
          ok: true,
          opened: { response: r2.data, onVerified: () => reportCompletion(completionUrl, completionToken, opts,), },
        };
      }

      return {
        ok: false,
        error: result.status !== undefined
          ? `Hugging Bay signed download failed [${result.status}]`
          : "Hugging Bay signed download failed",
      };
    }

    return {
      ok: true,
      opened: { response: result.data, onVerified: () => reportCompletion(completionUrl, completionToken, opts,), },
    };
  }

  return { ok: false, error: "Hugging Bay signed download failed after refresh", };
}
