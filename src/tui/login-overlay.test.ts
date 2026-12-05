// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Sign-in form: masked secret, token persistence and inline error handling. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./account-api";
import { LoginOverlay, } from "./login-overlay";
const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

function stub(result: (url: string,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => result(url,) as Promise<FetchResult<T>>,
  );
}

function type(overlay: LoginOverlay, text: string,): void {
  for (const char of text) { overlay.handleInput(char,); }
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("LoginOverlay", () => {
  it("masks the password and never renders the secret or token", async () => {
    stub((url,) =>
      url.endsWith("/auth/login",)
        ? Promise.resolve({
          ok: true,
          data: "OK",
          status: 200,
          headers: new Headers({ "Set-Cookie": "ll_token=tok-abc; Path=/", },),
        },)
        : Promise.resolve({
          ok: true,
          data: { id: "u1", username: "alice", display_name: "Alice", role: "admin", },
          status: 200,
          headers: new Headers(),
        },)
    );

    const persisted: (string | undefined)[] = [];
    const changed: (string | undefined)[] = [];
    const overlay = new LoginOverlay({
      persistToken: (token,) => persisted.push(token,),
      onSessionTokenChange: (token,) => changed.push(token,),
    },);

    overlay.show();
    type(overlay, "alice",);
    overlay.handleInput("\t",);
    type(overlay, "hunter2",);

    const form = overlay.render(70,).join("\n",);
    expect(form,).toContain("user: alice",);
    expect(form,).not.toContain("hunter2",);
    expect(form,).not.toContain("tok-abc",);

    overlay.handleInput("\r",);
    await flush();
    await flush();

    expect(persisted,).toEqual(["tok-abc",],);
    expect(changed,).toEqual(["tok-abc",],);
    const signedIn = overlay.render(70,).join("\n",);
    expect(signedIn,).toContain("Signed in as Alice",);
    expect(signedIn,).not.toContain("hunter2",);
    expect(signedIn,).not.toContain("tok-abc",);
  });

  it("shows an inline error and clears the secret on 401", async () => {
    stub(() =>
      Promise.resolve({
        ok: false,
        error: new Error("hunter2 rejected",),
        status: 401,
        headers: new Headers(),
      },)
    );

    const persisted: string[] = [];
    const overlay = new LoginOverlay({ persistToken: (token,) => persisted.push(token!,), },);
    overlay.show();
    type(overlay, "alice",);
    overlay.handleInput("\t",);
    type(overlay, "hunter2",);
    overlay.handleInput("\r",);
    await flush();
    await flush();

    expect(overlay.render(70,).join("\n",),).toContain("Invalid username or password.",);
    expect(overlay.render(70,).join("\n",),).not.toContain("hunter2",);
    expect(persisted,).toEqual([],);
  });

  it("does not persist or broadcast a token when account verification fails", async () => {
    stub((url,) =>
      url.endsWith("/auth/login",)
        ? Promise.resolve({
          ok: true,
          data: "OK",
          status: 200,
          headers: new Headers({ "Set-Cookie": "ll_token=tok-abc; Path=/", },),
        },)
        : Promise.resolve({
          ok: false,
          error: new Error("offline",),
          status: 401,
          headers: new Headers(),
        },)
    );

    const persisted: string[] = [];
    const changed: string[] = [];
    const overlay = new LoginOverlay({
      persistToken: (token,) => persisted.push(token!,),
      onSessionTokenChange: (token,) => changed.push(token!,),
    },);

    overlay.show();
    type(overlay, "alice",);
    overlay.handleInput("\t",);
    type(overlay, "hunter2",);
    overlay.handleInput("\r",);
    await flush();
    await flush();

    expect(persisted,).toEqual([],);
    expect(changed,).toEqual([],);
    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("Account check failed",);
    expect(rows,).not.toContain("tok-abc",);
  });

  it("honours isTyping and the global dismiss contract", () => {
    const overlay = new LoginOverlay({ onRequestRender: () => {}, },);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.dismiss(),).toBe(false,);
    overlay.show();
    expect(overlay.isTyping(),).toBe(true,);
    expect(overlay.capturesInput("q",),).toBe(true,);
    expect(overlay.capturesInput("\x1b",),).toBe(false,);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

// hint: Logic changed on both sides. Requires understanding intent of each change.
  it("ignores a second Enter while sign-in is in flight", async () => {
    const gates = [
      Promise.withResolvers<FetchResult<unknown>>(),
      Promise.withResolvers<FetchResult<unknown>>(),
    ];

    let loginCalls = 0;
    stub((url,) => {
      if (url.endsWith("/auth/login",)) {
        return gates[loginCalls++]!.promise;
      }

      return Promise.resolve({
        ok: true,
        data: { id: "u1", username: "alice", display_name: "Alice", role: "user", },
        status: 200,
        headers: new Headers(),
      },);
    },);

    const persisted: string[] = [];
    const overlay = new LoginOverlay({ persistToken: (token,) => persisted.push(token!,), },);
    overlay.show();
    type(overlay, "alice",);
    overlay.handleInput("\t",);
    type(overlay, "hunter2",);
    overlay.handleInput("\r",);
    expect(overlay.render(70,).join("\n",),).toContain("Signing in…",);
    overlay.handleInput("\r",);

    gates[0]!.resolve({
      ok: true,
      data: "OK",
      status: 200,
      headers: new Headers({ "Set-Cookie": "ll_token=tok-abc; Path=/", },),
    },);

    await flush();
    await flush();

    expect(loginCalls,).toBe(1,);
    expect(persisted,).toEqual(["tok-abc",],);
    expect(overlay.render(70,).join("\n",),).toContain("Signed in as Alice",);

    // The guard resets in finally: a later submit goes through and clears the new secret.
    type(overlay, "hunter2",);
    overlay.handleInput("\r",);
    expect(loginCalls,).toBe(2,);
    expect(overlay.render(70,).join("\n",),).toContain("Signing in…",);
    gates[1]!.resolve({
      ok: false,
      error: new Error("offline",),
      status: 401,
      headers: new Headers(),
    },);

    await flush();
    await flush();
    expect(overlay.render(70,).join("\n",),).not.toContain("hunter2",);
  it("waits for server readiness instead of blaming credentials", async () => {
    const gate = Promise.withResolvers<void>();
    let logins = 0;
    stub(() => {
      logins += 1;
      return Promise.resolve({
        ok: false,
        error: new Error("nope",),
        status: 401,
        headers: new Headers(),
      },);
    },);

    const overlay = new LoginOverlay({ whenServerReady: () => gate.promise, },);
    overlay.show();
    type(overlay, "alice",);
    overlay.handleInput("\t",);
    type(overlay, "hunter2",);
    overlay.handleInput("\r",);
    await flush();

    expect(logins,).toBe(0,);
    expect(overlay.render(70,).join("\n",),).toContain("starting local server",);

    gate.resolve();
    await flush();
    await flush();
    expect(logins,).toBe(1,);
  });
});
