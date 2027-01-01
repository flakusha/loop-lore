// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** F7 settings: account state, one-key actions and token clearing on sign-out. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./account-api";
import { setFetch as setConfigFetch, } from "./config-overlay-api";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { SettingsOverlay, } from "./settings-overlay";
import { stripAnsi, } from "./test-support";

const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

function meOk(username: string, display: string,): FetchResult<unknown> {
  return {
    ok: true,
    data: { id: "u1", username, display_name: display, role: "admin", },
    status: 200,
    headers: new Headers(),
  };
}

const offline: FetchResult<unknown> = { ok: false, error: new Error("offline",), status: 401, headers: new Headers(), };

function stub(result: (url: string, options: SafeFetchOptions,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
      result(url, options ?? {},) as Promise<FetchResult<T>>,
  );
}

function makeOverlay(overrides: Partial<{
  clearToken: () => void;
  readToken: () => string | undefined;
  onSessionTokenChange: () => void;
}> = {},): { overlay: SettingsOverlay; calls: string[] } {
  const calls: string[] = [];
  const overlay = new SettingsOverlay({
    sessionToken: "tok",
    onSignIn: () => calls.push("sign-in",),
    onKeys: () => calls.push("keys",),
    onAdmin: () => calls.push("admin",),
    onModels: () => calls.push("models",),
    onClaimSolo: () => calls.push("claim-solo",),
    onRefresh: () => calls.push("refresh",),
    clearToken: overrides.clearToken,
    readToken: overrides.readToken,
    onSessionTokenChange: overrides.onSessionTokenChange,
  },);

  return { overlay, calls, };
}

afterEach(() => {
  setFetch(safeFetch,);
  setConfigFetch(safeFetch,);
},);

describe("SettingsOverlay", () => {
  it("shows /auth/me state and dispatches action letters while focused", async () => {
    stub(() =>
      Promise.resolve({
        ok: true,
        data: { id: "u1", username: "alice", display_name: "Alice", role: "admin", },
        status: 200,
        headers: new Headers(),
      },)
    );

    const { overlay, calls, } = makeOverlay();
    overlay.show();
    await flush();

    expect(overlay.render(70,).join("\n",),).toContain("Signed in as Alice (admin)",);
    expect(overlay.render(70,).join("\n",),).toContain("o: Sign out",);

    for (const key of ["i", "b", "a", "m", "u", "r",]) { overlay.handleInput(key,); }
    expect(calls,).toEqual(["sign-in", "keys", "admin", "models", "claim-solo", "refresh",],);
  });

  it("signs out: revokes the session, clears the token and notifies the host", async () => {
    const methods: (string | undefined)[] = [];
    stub((_url, options,) => {
      methods.push(options.method,);
      return options.method === "POST"
        ? Promise.resolve({ ok: true, data: true, status: 200, headers: new Headers(), } as const,)
        : Promise.resolve({ ok: false, error: new Error("offline",), status: 401, headers: new Headers(), } as const,);
    },);

    let cleared = 0;
    let notified = 0;
    const { overlay, } = makeOverlay({
      clearToken: () => cleared++,
      readToken: () => undefined,
      onSessionTokenChange: () => notified++,
    },);

    overlay.show();
    await flush();
    overlay.handleInput("o",);
    await flush();
    await flush();

    expect(methods,).toContain("POST",);
    expect(cleared,).toBe(1,);
    expect(notified,).toBe(1,);
    expect(overlay.render(70,).join("\n",),).toContain("Signed out",);
  });

  it("keeps the local token when the server refuses sign-out", async () => {
    stub((_url, options,) =>
      options.method === "POST"
        ? Promise.resolve(
          { ok: false, error: new Error("server refused",), status: 500, headers: new Headers(), } as const,
        )
        : Promise.resolve({
          ok: true,
          data: { id: "u1", username: "alice", display_name: "Alice", role: "admin", },
          status: 200,
          headers: new Headers(),
        },)
    );

    let cleared = 0;
    let notified = 0;
    const { overlay, } = makeOverlay({
      clearToken: () => cleared++,
      readToken: () => undefined,
      onSessionTokenChange: () => notified++,
    },);

    overlay.show();
    await flush();
    overlay.handleInput("o",);
    await flush();
    await flush();

    expect(cleared,).toBe(0,);
    expect(notified,).toBe(0,);
    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("HTTP 500",);
    expect(rows,).toContain("Signed in as Alice",);
  });

  it("warns when a config token still resolves after sign-out", async () => {
    stub((_url, options,) =>
      options.method === "POST"
        ? Promise.resolve({ ok: true, data: true, status: 200, headers: new Headers(), } as const,)
        : Promise.resolve({ ok: false, error: new Error("offline",), status: 401, headers: new Headers(), } as const,)
    );

    const { overlay, } = makeOverlay({
      clearToken: () => {},
      readToken: () => "cfg-token",
    },);

    overlay.show();
    await flush();
    overlay.handleInput("o",);
    await flush();
    await flush();

    expect(overlay.render(70,).join("\n",),).toContain("remove [tui].sessionToken from config",);
  });

  it("opens diagnostics view and shows local runtime info without secrets", () => {
    stub(() => Promise.resolve(meOk("alice", "Alice",),));
    const calls: string[] = [];
    const overlay = new SettingsOverlay({
      sessionToken: "tok",
      onSignIn: () => calls.push("sign-in",),
      onKeys: () => calls.push("keys",),
      onAdmin: () => calls.push("admin",),
      onModels: () => calls.push("models",),
      onClaimSolo: () => calls.push("claim-solo",),
      onRefresh: () => calls.push("refresh",),
      getDiagnostics: () => ({
        tuiLogPath: "/tmp/ll/logs/tui.jsonl",
        tuiLogExists: true,
        tuiLogSizeBytes: 2048,
        tuiLogMtime: "2026-12-29T00:00:00.000Z",
        instanceDir: "/tmp/ll/state/default",
        instanceSlug: "default",
        dbPath: "/tmp/ll/state/default/looplore.db",
        apiBase: "http://127.0.0.1:55123",
        serverState: "not-started",
        serverError: "skipped: config is invalid",
        configStatus: "invalid (using defaults)",
        configError: "AUTH POLICY: bad",
        authRequired: undefined,
        authModeEnvSet: false,
        runModeDev: false,
        configFiles: [
          { label: "project config.local.yaml", path: "/proj/config.local.yaml", exists: false, },
          {
            label: "instance promotion config.local.yaml",
            path: "/tmp/ll/state/default/config.local.yaml",
            exists: true,
          },
        ],
        version: "0.1.0",
        gitSha: "abc1234",
        runtime: "bun 1.3.0",
        platform: "linux x64",
      }),
    },);

    overlay.show();
    overlay.handleInput("d",);

    const text = overlay.render(100,).join("\n",);
    expect(text,).toContain("Diagnostics / logs",);
    expect(text,).toContain("/tmp/ll/logs/tui.jsonl",);
    expect(text,).toContain("not-started",);
    expect(text,).toContain("AUTH POLICY: bad",);
    expect(text,).toContain("AUTH_REQUIRED env: unset",);
    expect(text,).toContain("project config.local.yaml",);
    expect(text,).toContain("instance promotion config.local.yaml",);
    expect(text,).toContain("bun 1.3.0",);
    expect(text,).not.toContain("secret=",);
    expect(text,).not.toContain("token",);

    overlay.handleInput("c",);
    expect(overlay.render(100,).join("\n",),).toContain("BYOK provider keys",);
  });

  it("joins the full-screen dismiss chain", () => {
    const { overlay, } = makeOverlay();
    expect(overlay.dismiss(),).toBe(false,);
    overlay.show();
    expect(overlay.isVisible(),).toBe(true,);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("a stale /auth/me response loses to the newer one after hide + reopen", async () => {
    const pending: Promise<FetchResult<unknown>>[] = [];
    stub(() => {
      const next = pending.shift();
      return (next ?? Promise.resolve(offline,)) as Promise<FetchResult<unknown>>;
    },);

    const slow = Promise.withResolvers<FetchResult<unknown>>();
    const fast = Promise.withResolvers<FetchResult<unknown>>();
    pending.push(slow.promise, fast.promise,);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush(); // refresh #1 has issued its /auth/me -> slow response
    overlay.hide();
    overlay.show();
    await flush(); // refresh #2 has issued its /auth/me -> fast response
    slow.resolve(meOk("alice", "Alice",),);
    fast.resolve(meOk("bob", "Bob",),);
    await flush();

    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("Signed in as Bob (admin)",);
    expect(rows,).not.toContain("Alice",);
  });

  it("an /auth/me response arriving after hide does not write account or status", async () => {
    const me = Promise.withResolvers<FetchResult<unknown>>();
    stub(() => me.promise as Promise<FetchResult<unknown>>);

    const { overlay, } = makeOverlay();
    overlay.show();
    overlay.hide();
    me.resolve(meOk("alice", "Alice",),);
    await flush();

    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).not.toContain("Signed in as",);
  });

  it("sign-out resolved after hide still revokes locally but leaves the reopen status intact", async () => {
    const logoutCall = Promise.withResolvers<FetchResult<unknown>>();
    const meResponses: FetchResult<unknown>[] = [meOk("alice", "Alice",), offline,];
    stub((_url, options,) => {
      if (options.method === "POST") {
        return logoutCall.promise as Promise<FetchResult<unknown>>;
      }

      return Promise.resolve(meResponses.shift() ?? offline,);
    },);

    let cleared = 0;
    let notified = 0;
    const { overlay, } = makeOverlay({
      clearToken: () => cleared++,
      readToken: () => undefined,
      onSessionTokenChange: () => notified++,
    },);

    overlay.show();
    await flush();
    expect(overlay.render(70,).join("\n",),).toContain("Signed in as Alice",);

    overlay.handleInput("o",);
    overlay.hide();
    logoutCall.resolve({ ok: true, data: true, status: 200, headers: new Headers(), },);
    await flush();
    await flush();

    expect(cleared,).toBe(1,);
    expect(notified,).toBe(1,);
    expect(meResponses.length,).toBe(0,); // /auth/me + factors consumed both stubs; sign-out fired no /auth/me while hidden
    const hiddenRows = overlay.render(70,).join("\n",);
    expect(hiddenRows,).not.toContain(LOCAL_SERVER_STARTING,);
    expect(hiddenRows,).not.toContain("Signed out",);

    overlay.show();
    await flush();
    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("i: Sign in",); // fresh /auth/me after reopen
    expect(rows,).not.toContain("Signed out",);
  });

  it("renders enrolled factors and runs the TOTP enroll prompt", async () => {
    const bodies: unknown[] = [];
    stub((url, options,) => {
      bodies.push(options.body,);
      if (url.includes("/auth/me",)) { return Promise.resolve(meOk("alice", "Alice",),); }
      if (url.includes("/auth/factors/totp/enroll",)) {
        return Promise.resolve(
          {
            ok: true,
            data: { factorId: "t1", secret: "SECRET1", otpauthUri: "otpauth://totp/x?secret=SECRET1", },
            status: 200,
            headers: new Headers(),
          } as const,
        );
      }

      if (url.includes("/auth/factors/totp/confirm",)) {
        return Promise.resolve(
          {
            ok: true,
            data: { verified: true, recoveryCodes: ["rc-1",], },
            status: 200,
            headers: new Headers(),
          } as const,
        );
      }

      if (url.includes("/auth/factors",)) {
        return Promise.resolve(
          {
            ok: true,
            data: { factors: [{ factorId: "t1", kind: "totp", target: null, verifiedAt: 1, createdAt: 2, },], },
            status: 200,
            headers: new Headers(),
          } as const,
        );
      }

      return Promise.resolve(offline,);
    },);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush();
    await flush();
    const rows = overlay.render(90,).join("\n",);
    expect(rows,).toContain("Factor: totp",);
    expect(rows,).toContain("verified",);
    expect(rows,).toContain("Change password",);
    overlay.handleInput("t",);
    await flush();
    const secretRows = overlay.render(90,).join("\n",);
    expect(secretRows,).toContain("SECRET1",);
    expect(secretRows,).toContain("otpauth://totp/x?secret=SECRET1",);
    for (const ch of "123456") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    await flush();
    expect(bodies,).toContainEqual({ factorId: "t1", code: "123456", },);
    expect(overlay.render(90,).join("\n",),).toContain("rc-1",);
    overlay.handleInput("\x1b",);
    expect(overlay.render(90,).join("\n",),).not.toContain("rc-1",);
  });

  it("changes password through masked prompts and warns about revoked sessions", async () => {
    const bodies: unknown[] = [];
    stub((url, options,) => {
      bodies.push(options.body,);
      if (url.includes("/auth/me",)) { return Promise.resolve(meOk("alice", "Alice",),); }
      if (url.includes("/auth/password/change",)) {
        return Promise.resolve({ ok: true, data: { ok: true, }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/factors",)) {
        return Promise.resolve({ ok: true, data: { factors: [], }, status: 200, headers: new Headers(), } as const,);
      }

      return Promise.resolve(offline,);
    },);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush();
    await flush();
    overlay.handleInput("p",);
    for (const ch of "oldpw") { overlay.handleInput(ch,); }
    expect(overlay.render(90,).join("\n",),).not.toContain("oldpw",);
    overlay.handleInput("\r",);
    for (const ch of "newpw") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    expect(bodies,).toContainEqual({ currentPassword: "oldpw", newPassword: "newpw", },);
    expect(overlay.render(90,).join("\n",),).toContain("other sessions revoked",);
  });

  it("changes recovery email: prompts new email then a masked token, echoing neither", async () => {
    const bodies: unknown[] = [];
    stub((url, options,) => {
      bodies.push(options.body,);
      if (url.includes("/auth/me",)) { return Promise.resolve(meOk("alice", "Alice",),); }
      if (url.includes("/auth/email/change/request",) || url.includes("/auth/email/change/confirm",)) {
        return Promise.resolve({ ok: true, data: { ok: true, }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/factors",)) {
        return Promise.resolve({ ok: true, data: { factors: [], }, status: 200, headers: new Headers(), } as const,);
      }

      return Promise.resolve(offline,);
    },);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush();
    await flush();
    expect(overlay.render(90,).join("\n",),).toContain("Change recovery email",);
    overlay.handleInput("n",);
    for (const ch of "new@b.c") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    for (const ch of "tok-secret") { overlay.handleInput(ch,); }
    expect(overlay.render(90,).join("\n",),).not.toContain("tok-secret",);
    overlay.handleInput("\r",);
    await flush();
    expect(bodies,).toContainEqual({ newEmail: "new@b.c", },);
    expect(bodies,).toContainEqual({ token: "tok-secret", },);
    const rows = overlay.render(90,).join("\n",);
    expect(rows,).toContain("Recovery email changed",);
    expect(rows,).not.toContain("tok-secret",);
    expect(rows,).not.toContain("new@b.c",);
  });

  it("disables TOTP, deletes an enrolled factor and handles cancel paths", async () => {
    const bodies: Array<{ url: string; method?: string; body?: unknown }> = [];
    let factors = [
      { factorId: "t1", kind: "totp", target: null, verifiedAt: 1, createdAt: 2, },
      { factorId: "f2", kind: "webauthn", target: "yubikey", verifiedAt: null, createdAt: 3, },
    ];

    stub((url, options,) => {
      bodies.push({ url, method: options.method, body: options.body, },);
      if (url.includes("/auth/me",)) { return Promise.resolve(meOk("alice", "Alice",),); }
      if (url.includes("/auth/factors/totp/verify",)) {
        factors = factors.filter((f,) => f.factorId !== "t1");
        return Promise.resolve({ ok: true, data: { disabled: true, }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/factors/",) && options.method === "DELETE") {
        const id = url.split("/",).pop();
        factors = factors.filter((f,) => f.factorId !== id);
        return Promise.resolve({ ok: true, data: { ok: true, }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/factors",)) {
        return Promise.resolve({ ok: true, data: { factors, }, status: 200, headers: new Headers(), } as const,);
      }

      return Promise.resolve(offline,);
    },);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush();
    await flush();

    overlay.handleInput("e",);
    for (const ch of "123456") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    overlay.handleInput("n",);
    overlay.handleInput("\r",);
    await flush();
    expect(overlay.render(90,).join("\n",),).toContain("Disable cancelled",);
    expect(bodies.some((b,) => b.url.includes("/auth/factors/totp/verify",)),).toBe(false,);

    overlay.handleInput("e",);
    for (const ch of "123456") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    overlay.handleInput("y",);
    overlay.handleInput("\r",);
    await flush();
    await flush();
    expect(
      bodies.some((b,) => b.url.includes("/auth/factors/totp/verify",) && JSON.stringify(b.body,).includes("123456",)),
    ).toBe(true,);

    expect(overlay.render(90,).join("\n",),).toContain("TOTP disabled",);

    for (let i = 0; i < 14; i++) { overlay.handleInput("j",); }
    overlay.handleInput("\r",);
    for (const ch of "delete") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    await flush();
    expect(bodies.some((b,) => b.method === "DELETE" && b.url.includes("/auth/factors/f2",)),).toBe(true,);
    expect(overlay.render(90,).join("\n",),).toContain("Factor deleted",);

    overlay.handleInput("e",);
    expect(overlay.render(90,).join("\n",),).toContain("No TOTP factor enrolled",);
  });

  it("runs forgot/reset password prompts and surfaces request errors", async () => {
    const bodies: unknown[] = [];
    stub((url, options,) => {
      bodies.push(options.body,);
      if (url.includes("/auth/me",)) { return Promise.resolve(meOk("alice", "Alice",),); }
      if (url.includes("/auth/factors",)) {
        return Promise.resolve({ ok: true, data: { factors: [], }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/password/forgot",) || url.includes("/auth/password/reset",)) {
        return Promise.resolve({ ok: true, data: { ok: true, }, status: 200, headers: new Headers(), } as const,);
      }

      if (url.includes("/auth/email/change/request",)) {
        return Promise.resolve(
          { ok: false, error: new Error("email down",), status: 500, headers: new Headers(), } as const,
        );
      }

      return Promise.resolve(offline,);
    },);

    const { overlay, } = makeOverlay();
    overlay.show();
    await flush();
    await flush();

    overlay.handleInput("f",);
    for (const ch of "a@b.c") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    expect(bodies,).toContainEqual({ email: "a@b.c", },);
    expect(overlay.render(90,).join("\n",),).toContain("Reset email requested",);

    overlay.handleInput("g",);
    for (const ch of "tok-1") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    for (const ch of "newpw") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    expect(bodies,).toContainEqual({ token: "tok-1", password: "newpw", },);
    expect(overlay.render(90,).join("\n",),).toContain("Password reset",);

    overlay.handleInput("n",);
    for (const ch of "x@y.z") { overlay.handleInput(ch,); }
    overlay.handleInput("\r",);
    await flush();
    expect(overlay.render(90,).join("\n",),).toContain("HTTP 500",);
  });
});

describe("SettingsOverlay config filter", () => {
  it("claims filter keys, clears on first Esc and lets the shell dismiss on the second", async () => {
    stub((url,) =>
      url.includes("/auth/me",)
        ? Promise.resolve(meOk("alice", "Alice",),)
        : Promise.resolve({ ok: true, data: {}, status: 200, headers: new Headers(), },)
    );

    setConfigFetch(
      (async () => ({
        ok: true,
        data: {
          role: "admin",
          sections: [{
            key: "app",
            title: "Application",
            scope: "user",
            fields: [{
              key: "app.name",
              label: "App name",
              type: "string",
              default: "LoLore",
              required: false,
              secret: false,
              restart: false,
              perChat: false,
              editable: true,
              scope: "user",
            },],
          },],
        },
        status: 200,
        headers: new Headers(),
      })) as Parameters<typeof setConfigFetch>[0],
    );

    const { overlay, calls, } = makeOverlay();
    overlay.show();
    await flush();
    overlay.handleInput("c",); // open the embedded config page
    await flush();
    expect(overlay.isTyping(),).toBe(false,);
    expect(overlay.capturesInput("\x1b",),).toBe(false,);

    overlay.handleInput("/",);
    expect(overlay.isTyping(),).toBe(true,);
    for (const key of ["\x1b", "q", "c", "a", "/",]) {
      expect(overlay.capturesInput(key,),).toBe(true,);
    }

    expect(overlay.capturesInput("\x1bOP",),).toBe(false,); // F1 stays with the shell
    for (const ch of "qc/a") {
      overlay.handleInput(ch,);
    }

    expect(stripAnsi(overlay.render(80,).join("\n",),),).toContain("qc/a (0)",);
    expect(calls,).toEqual([],);
    overlay.handleInput("\x1b",); // first Esc clears filter
    expect(overlay.isTyping(),).toBe(false,);
    expect(overlay.capturesInput("\x1b",),).toBe(false,); // second Esc reaches the shell
    expect(overlay.dismiss(),).toBe(true,);
  });
});
