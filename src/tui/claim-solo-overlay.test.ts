// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Claim-solo overlay: field focus, validation, API wiring, and shell-key contract. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchFailure, FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./account-api";
import { ClaimSoloOverlay, } from "./claim-solo-overlay";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

function stubBy(result: (url: string, options: SafeFetchOptions,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      const opts = options ?? {};
      calls.push({ url, options: opts, },);
      return result(url, opts,) as Promise<FetchResult<T>>;
    },
  );
}

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

function failWithBody(status: number, body: unknown,): Promise<FetchResult<never>> {
  const error = new Error(`HTTP ${status}: Bad Request`,) as FetchFailure;
  error.body = body;
  return Promise.resolve({ ok: false, error, status, headers: new Headers(), },);
}

function renderText(overlay: ClaimSoloOverlay, width = 80,): string {
  return overlay.render(width,).join("\n",);
}

async function submitAndSettle(overlay: ClaimSoloOverlay,): Promise<void> {
  overlay.handleInput("\r",);
  await flush();
  await flush();
  await flush();
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("ClaimSoloOverlay", () => {
  it("renders visible state with basic fields and hints", () => {
    const overlay = new ClaimSoloOverlay({ whenServerReady: () => Promise.resolve(), },);
    overlay.show();

    const text = renderText(overlay,);
    expect(overlay.isVisible(),).toBe(true,);
    expect(text,).toContain("Claim solo account",);
    expect(text,).toContain("Convert the local solo/demo account into a normal account.",);
    expect(text,).toContain("user:",);
    expect(text,).toContain("pass:",);
    expect(text,).toContain("Tab: switch field | Enter: claim | Esc: close",);
  });

  it("tab switches focus between username and password", () => {
    const overlay = new ClaimSoloOverlay({ whenServerReady: () => Promise.resolve(), },);
    overlay.show();

    overlay.handleInput("a",);
    expect(renderText(overlay,),).toContain("user: a",);

    overlay.handleInput("\t",);
    overlay.handleInput("b",);
    const afterTab = renderText(overlay,);
    expect(afterTab,).toContain("user: a",);
    expect(afterTab,).not.toContain("pass: b",);
    expect(afterTab,).toContain("pass: •",);

    overlay.handleInput("\t",);
    overlay.handleInput("c",);
    expect(renderText(overlay,),).toContain("user: ac",);
  });

  it("empty submit shows required error and does not call API", async () => {
    stubBy(() => ok({},));
    const overlay = new ClaimSoloOverlay({ whenServerReady: () => Promise.resolve(), },);
    overlay.show();

    await submitAndSettle(overlay,);

    expect(calls,).toHaveLength(0,);
    expect(renderText(overlay,),).toContain("Username and password are required",);
  });

  it("successful claim calls claimSoloAccount, clears password, shows success, and calls onClaimed", async () => {
    let claimed = 0;
    stubBy((url, options,) => {
      expect(url,).toContain("/api/v1/auth/claim-solo",);
      expect(options.method,).toBe("POST",);
      expect(options.body,).toEqual({ username: "alice", password: "pw-ok", },);
      return ok({ userId: "u1", username: "alice", displayName: "Alice", role: "admin", },);
    },);

    const overlay = new ClaimSoloOverlay({
      whenServerReady: () => Promise.resolve(),
      onClaimed: () => {
        claimed++;
      },
    },);

    overlay.show();

    for (const ch of "alice") { overlay.handleInput(ch,); }
    overlay.handleInput("\t",);
    for (const ch of "pw-ok") { overlay.handleInput(ch,); }
    expect(renderText(overlay,),).toContain("pass: •••••",);

    await submitAndSettle(overlay,);

    expect(calls,).toHaveLength(1,);
    expect(claimed,).toBe(1,);
    const text = renderText(overlay,);
    expect(text,).toContain("Claimed alice",);
    expect(text,).toContain("Sign in with the new password.",);
    expect(text,).not.toContain("pw-ok",);
    expect(text,).toContain("pass: ",);
    expect(text,).not.toContain("•••••",);
  });

  it("failed claim shows sanitized error, clears password, and does not call onClaimed", async () => {
    let claimed = 0;
    stubBy(() => failWithBody(400, { error: "Invalid username [bad] pw-secret", },));

    const overlay = new ClaimSoloOverlay({
      whenServerReady: () => Promise.resolve(),
      onClaimed: () => {
        claimed++;
      },
    },);

    overlay.show();

    for (const ch of "alice") { overlay.handleInput(ch,); }
    overlay.handleInput("\t",);
    for (const ch of "pw-secret") { overlay.handleInput(ch,); }

    await submitAndSettle(overlay,);

    expect(claimed,).toBe(0,);
    const text = renderText(overlay,);
    expect(text,).toContain("Invalid username",);
    expect(text,).not.toContain("pw-secret",);
    expect(text,).toContain("pass: ",);
    expect(text,).not.toContain("•••••••••",);
  });

  it("Esc dismisses/hides; shell-owned keys are not captured as typing", () => {
    const overlay = new ClaimSoloOverlay({ whenServerReady: () => Promise.resolve(), },);
    expect(overlay.capturesInput("a",),).toBe(false,);

    overlay.show();
    expect(overlay.isVisible(),).toBe(true,);
    expect(overlay.capturesInput("a",),).toBe(true,);
    expect(overlay.capturesInput("\t",),).toBe(true,);
    expect(overlay.capturesInput("\x1b[18~",),).toBe(false,); // F7
    expect(overlay.capturesInput("\x1b[15~",),).toBe(false,); // F5
    expect(overlay.capturesInput("\x1b",),).toBe(false,); // Esc handled by dismiss
    expect(overlay.capturesInput("\x03",),).toBe(false,); // Ctrl+C

    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.dismiss(),).toBe(false,);
  });
});
