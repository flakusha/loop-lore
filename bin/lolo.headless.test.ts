// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for headless `bin/lolo.ts` subcommands + `src/cli/headless.ts`.
 *
 * Dispatch layer: `bin/lolo.ts` prints usage errors without touching the
 * network. HTTP layer: `setHeadlessFetch` pins responses in-process.
 */

import { beforeEach, describe, expect, test, } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, } from "node:path";
import {
  headlessAssetUpload,
  headlessCharacterCreate,
  headlessChatCreate,
  headlessChatSend,
  headlessGenerate,
  headlessGenerateStream,
  resetHeadlessCsrf,
  setHeadlessFetch,
} from "../src/cli/headless";
import { jsonParseOr, jsonStringifyOr, safeJsonParse, } from "../src/utils";

import { toDate, } from "../src/utils/date";

beforeEach(() => {
  resetHeadlessCsrf();
},);

function stubRoutes(routes: Record<string, { status: number; body: unknown }>,) {
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  setHeadlessFetch(
    (async (url: string | URL | Request, init?: RequestInit,) => {
      const urlStr = String(url,);
      const headers = new Headers(init?.headers,);
      let body: unknown = null;
      const parsed = init?.body ? safeJsonParse(String(init.body,),) : null;
      body = parsed ? (parsed.ok ? parsed.value ?? "non-json" : "non-json") : null;
      calls.push({ url: urlStr, method: init?.method ?? "GET", auth: headers.get("authorization",), body, },);
      const path = new URL(urlStr,).pathname;
      const route = routes[path] ??
        (path === "/api/v1/auth/me" ? { status: 200, body: {}, } : { status: 404, body: { error: "not found", }, });

      return new Response(jsonStringifyOr(route.body,), {
        status: route.status,
        headers: { "Content-Type": "application/json", },
      },);
    }) as typeof fetch,
  );

  return calls;
}

function stubSse(frame: string,) {
  setHeadlessFetch(
    (async () =>
      new Response(frame, {
        status: 200,
        headers: { "Content-Type": "text/event-stream", },
      },)) as unknown as typeof fetch,
  );
}

describe("headless HTTP layer", () => {
  test("chat create posts name and reads id", async () => {
    const calls = stubRoutes({ "/api/v1/chats": { status: 201, body: { id: "chat-1", }, }, },);
    const result = await headlessChatCreate("x", undefined,);
    expect(result,).toEqual({ ok: true, data: { id: "chat-1", }, },);
    expect(calls.at(-1,)?.body,).toEqual({ name: "x", },);
    expect(calls.at(-1,)?.auth,).toBeNull();
  });

  test("chat send carries the bearer token", async () => {
    const calls = stubRoutes({ "/api/v1/chats/chat-1/messages": { status: 201, body: { id: "msg-1", }, }, },);
    const result = await headlessChatSend("chat-1", "hi", "tok",);
    expect(result.ok,).toBe(true,);
    expect(calls.at(-1,)?.auth,).toBe("Bearer tok",);
  });

  test("bare network failures point at doctor", async () => {
    for (const message of ["fetch failed", "Unable to connect. Is the computer able to access the url?",]) {
      setHeadlessFetch(
        (async () => {
          throw new Error(message,);
        }) as unknown as typeof fetch,
      );

      const result = await headlessChatCreate("x", undefined,);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error,).toContain("bun run doctor",); }
    }
  });

  test("chat send error surfaces message with status", async () => {
    stubRoutes({ "/api/v1/chats/c/messages": { status: 401, body: { error: "unauthorized", }, }, },);
    const result = await headlessChatSend("c", "hi", undefined,);
    expect(result,).toEqual({ ok: false, error: "unauthorized", status: 401, },);
  });

  test("generate posts the full body with client key", async () => {
    const calls = stubRoutes({
      "/api/v1/generation/generate": { status: 200, body: { messageId: "m", content: "hi", }, },
    },);

    const body = { chatId: "c", parentMessageId: "p", actorId: "a", idempotencyKey: "k", };
    const result = await headlessGenerate(body, undefined,);
    expect(result.ok,).toBe(true,);
    expect(calls.at(-1,)?.body,).toEqual(body,);
  });

  test("generate stream concatenates stream-update frames", async () => {
    stubSse("event: stream-update\ndata: hel\n\nevent: stream-update\ndata: lo\n\nevent: stream-done\ndata: {}\n\n",);
    const result = await headlessGenerateStream("c", undefined,);
    expect(result,).toEqual({ ok: true, data: { text: "hello", }, },);
  });

  test("generate stream surfaces stream-error as failure", async () => {
    stubSse("event: stream-error\ndata: boom\n\n",);
    const result = await headlessGenerateStream("c", undefined,);
    expect(result,).toEqual({ ok: false, error: "boom", },);
  });

  test("asset upload of a missing file fails without fetch", async () => {
    const calls = stubRoutes({},);
    const result = await headlessAssetUpload("/nope/missing.png", undefined,);
    expect(result.ok,).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });

  test("character create posts displayName with avatar assetId", async () => {
    const calls = stubRoutes({ "/api/v1/actors": { status: 201, body: { id: "actor-1", }, }, },);
    const result = await headlessCharacterCreate({ displayName: "N", assetId: "asset-1", }, undefined,);
    expect(result.ok,).toBe(true,);
    expect(calls.at(-1,)?.body,).toEqual({ displayName: "N", assetId: "asset-1", },);
  });

  test("chat create bootstraps CSRF then sends cookie and header", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const jar = new Response("{}", { headers: { "Set-Cookie": "csrf_token=tok123; Path=/", }, },);
    setHeadlessFetch(
      (async (url: string | URL | Request, init?: RequestInit,) => {
        const urlStr = String(url,);
        seen.push({ url: urlStr, headers: Object.fromEntries(new Headers(init?.headers,).entries(),), },);
        if (new URL(urlStr,).pathname === "/api/v1/auth/me") { return jar; }
        return new Response(jsonStringifyOr({ id: "chat-1", },), {
          status: 201,
          headers: { "Content-Type": "application/json", },
        },);
      }) as typeof fetch,
    );

    const result = await headlessChatCreate("x", undefined,);

    expect(result.ok,).toBe(true,);
    expect(seen.map((s,) => s.url),).toContain("http://localhost:3000/api/v1/auth/me",);
    const post = seen.at(-1,)!;
    expect(post.headers["cookie"],).toContain("csrf_token=tok123",);
    expect(post.headers["x-csrf-token"],).toBe("tok123",);
  });
});

const BIN = new URL("./lolo.ts", import.meta.url,).pathname;

/** Async CLI runner: lets a local stub server answer while the child runs. */
async function runAsync(
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; stdin?: string } = {},
) {
  const proc = Bun.spawn(["bun", BIN, ...args,], {
    cwd: options.cwd,
    env: { ...process.env, LOOP_LORE_NO_AUTOSTART: "1", ...options.env, },
    stdin: options.stdin === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  },);

  if (options.stdin !== undefined) {
    proc.stdin?.write(options.stdin,);
    proc.stdin?.end();
  }

  const stdout = await new Response(proc.stdout,).text();
  const stderr = await new Response(proc.stderr,).text();
  const exitCode = await proc.exited;
  return { exitCode, stdout, stderr, };
}

/** Gitignored scratch dir: keeps temp state inside the worktree. */
function scratchDir(prefix: string,) {
  const root = join(process.cwd(), ".tmp",);
  mkdirSync(root, { recursive: true, },);
  return mkdtempSync(join(root, prefix,),);
}

describe("bin/lolo.ts dispatch", () => {
  function run(...args: string[]) {
    const proc = Bun.spawnSync(["bun", BIN, ...args,], {
      env: { ...process.env, LOOP_LORE_NO_AUTOSTART: "1", },
    },);

    return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString(), };
  }

  test("help exits 0 without network", () => {
    const result = run("--help",);
    expect(result.exitCode,).toBe(0,);
    expect(result.stdout,).toContain("chat create",);
    expect(result.stdout,).toContain("?             Show the full key map",);
    expect(result.stdout,).toContain("bun run init / bun run doctor",);
  });

  test("harness doctor help and bad flags exit without network", { timeout: 20_000, }, () => {
    const help = run("harness", "doctor", "--help",);
    expect(help.exitCode,).toBe(0,);
    expect(help.stdout,).toContain("harness doctor [--json]",);

    const bad = run("harness", "doctor", "--bogus",);
    expect(bad.exitCode,).toBe(2,);
    expect(bad.stderr,).toContain("Unexpected option or argument",);
  },);

  test("init and doctor reach the shipped entry modules without a server", { timeout: 30_000, }, async () => {
    const dir = scratchDir("lolo-local-",);
    const env: Record<string, string | undefined> = {
      ...process.env,
      LOOP_LORE_STATE_DIR: dir,
      LOOP_LORE_INSTANCE: "lolo-local-test",
      LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1",
    };

    try {
      const initResult = await runAsync(["init", "--force",], { cwd: dir, env, },);
      expect(initResult.exitCode,).toBe(0,);
      expect(initResult.stdout,).toMatch(
        /Promoted config (?:written|adopted): |Dev environment: built-in fallback secrets are active|Nothing to promote: all PII secrets resolve from the environment/,
      );

      const initJson = await runAsync(["init", "--force", "--json",], { cwd: dir, env, },);
      expect(initJson.exitCode,).toBe(0,);
      const initParsed = safeJsonParse<{ data?: { code?: number; message?: string } }>(initJson.stdout,);
      expect(initParsed.ok,).toBe(true,);
      if (initParsed.ok) {
        expect(initParsed.value.data?.code,).toBe(0,);
        expect(initParsed.value.data?.message,).toBeTruthy();
      }

      const doctorResult = await runAsync(["doctor", "--json",], { cwd: dir, env, },);
      expect([0, 1,],).toContain(doctorResult.exitCode,);
      const parsed = safeJsonParse<{ data?: { allOk?: boolean; checks?: unknown[] } }>(doctorResult.stdout,);
      expect(parsed.ok,).toBe(true,);
      if (parsed.ok) {
        expect(parsed.value.data?.allOk,).toBe(doctorResult.exitCode === 0,);
        expect(Array.isArray(parsed.value.data?.checks,),).toBe(true,);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  },);

  test("chat send without message exits 2 with generated diagnostic", { timeout: 20_000, }, () => {
    const result = run("chat", "send", "chat-1",);
    expect(result.exitCode,).toBe(2,);
    expect(result.stderr,).toContain("Missing option",);
    expect(result.stderr,).toContain("--message",);
  },);

  test("generate without required flags exits 2 with generated diagnostic", { timeout: 20_000, }, () => {
    const result = run("generate", "--chat-id", "c",);
    expect(result.exitCode,).toBe(2,);
    expect(result.stderr,).toContain("Missing option",);
    expect(result.stderr,).toContain("--parent",);
  },);

  test("chat list forwards pagination and prints the envelope", async () => {
    let seenQuery = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request,) {
        const url = new URL(request.url,);
        if (url.pathname.endsWith("/chats",)) {
          seenQuery = url.search;
          return Response.json({ data: [{ id: "c1", },], total: 1, page: 2, pageSize: 5, },);
        }

        return Response.json({},);
      },
    },);

    try {
      const result = await runAsync(["chat", "list", "--page", "2", "--page-size", "5", "--json",], {
        env: {
          ...process.env,
          LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`,
          LOOP_LORE_NO_AUTOSTART: "1",
        },
      },);

      expect(result.exitCode,).toBe(0,);
      expect(seenQuery,).toBe("?page=2&pageSize=5",);
      expect(result.stdout,).toContain('"c1"',);
    } finally {
      server.stop(true,);
    }
  });

  test("unknown subcommand exits 2", () => {
    const result = run("frobnicate", "--json",);
    expect(result.exitCode,).toBe(2,);
  });

  test("server-down chat create exits non-zero with error JSON", { timeout: 20_000, }, () => {
    const result = Bun.spawnSync(
      ["bun", BIN, "chat", "create", "--name", "x", "--json",],
      { env: { ...process.env, LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1", LOOP_LORE_NO_AUTOSTART: "1", }, },
    );

    expect(result.exitCode,).not.toBe(0,);
    const parsed = safeJsonParse<{ error?: string }>(result.stdout.toString(),);
    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) { expect(parsed.value,).toHaveProperty("error",); }
  },);

  test("unknown command without flags exits 2 with a help hint", () => {
    const result = run("chatt",);
    expect(result.exitCode,).toBe(2,);
    expect(result.stderr,).toContain("Unexpected option or argument",);
    expect(result.stderr,).toContain("--help",);
  });

  test("per-command help exits 0 with that command usage", { timeout: 60_000, }, () => {
    const commands = [
      "chat",
      "generate",
      "assets",
      "characters",
      "login",
      "logout",
      "whoami",
      "byok",
      "admin",
      "harness",
      "uninstall",
      "backends",
    ];

    for (const command of commands) {
      const result = run(command, "--help",);
      expect(result.exitCode,).toBe(0,);
      expect(result.stdout,).toContain(`Usage: lolo ${command}`,);
    }

    const chatHelp = run("chat", "--help",).stdout;
    expect(chatHelp,).toContain("create",);
    expect(chatHelp,).toContain("send",);
    expect(chatHelp,).toContain("history",);
  },);

  test("help alias prints top-level and per-command usage", { timeout: 20_000, }, () => {
    const top = run("help",);
    expect(top.exitCode,).toBe(0,);
    expect(top.stdout,).toContain("Usage: lolo [options] [command]",);
    const one = run("help", "chat",);
    expect(one.exitCode,).toBe(0,);
    expect(one.stdout,).toContain("chat send <chatId>",);
  },);

  test("help accepts multi-word targets and honors --json", () => {
    const sub = run("help", "chat", "send",);
    expect(sub.exitCode,).toBe(0,);
    expect(sub.stdout,).toContain("chat send <chatId>",);
    expect(sub.stdout,).not.toContain("chat create",);

    const nested = run("help", "harness", "queue", "cancel",);
    expect(nested.exitCode,).toBe(0,);
    expect(nested.stdout,).toContain("harness queue cancel <id>",);

    const checkReport = run("help", "harness", "check", "report",);
    expect(checkReport.exitCode,).toBe(0,);
    expect(checkReport.stdout,).toContain("harness check report [--latest]",);

    const asJson = run("help", "chat", "send", "--json",);
    expect(asJson.exitCode,).toBe(0,);
    const parsed = safeJsonParse<{ data?: string }>(asJson.stdout,);
    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) { expect(parsed.value.data,).toContain("chat send <chatId>",); }
  });

  test("uninstall --json reports the unimplemented removal in one envelope", () => {
    const result = run("uninstall", "--purge", "--json",);
    expect(result.exitCode,).toBe(2,);
    const parsed = safeJsonParse<{ data?: { implemented?: boolean; blockedBy?: string; plan?: string[] } }>(
      result.stdout,
    );

    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) {
      expect(parsed.value.data?.implemented,).toBe(false,);
      expect(parsed.value.data?.blockedBy,).toBe("TASK-deinstallation-scenarios-clean-removal",);
      expect(parsed.value.data?.plan,).toContain("PURGE: data root removed",);
    }

    expect(result.stderr,).toContain("not implemented",);
  });

  test("provider rejections carry a doctor hint", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({ error: "Unknown provider", }, { status: 400, },);
      },
    },);

    try {
      const result = await runAsync(["byok", "add", "--provider", "ghost", "--key", "sk", "--json",], {
        env: {
          ...process.env,
          LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`,
          LOOP_LORE_NO_AUTOSTART: "1",
        },
      },);

      expect(result.exitCode,).toBe(1,);
      const parsed = safeJsonParse<{ error?: string }>(result.stdout,);
      expect(parsed.ok && parsed.value.error,).toContain("lolo doctor",);
    } finally {
      server.stop(true,);
    }
  });

  test("--version and -v print the package version", () => {
    const pkgRaw = readFileSync(new URL("../package.json", import.meta.url,), "utf8",);
    const version = jsonParseOr<{ version: string }>(pkgRaw, { version: "", },).version;
    for (const flag of ["--version", "-v",]) {
      const result = run(flag,);
      expect(result.exitCode,).toBe(0,);
      expect(result.stdout.trim(),).toBe(version,);
    }
  });

  test("unknown flag exits 2 without consuming its value", () => {
    const result = run("chat", "send", "chat-1", "--bogus", "victim", "-m", "hi",);
    expect(result.exitCode,).toBe(2,);
    expect(result.stderr,).toContain("Unexpected option or argument",);
    expect(result.stderr,).not.toContain("usage: lolo chat send",);
  });

  test("backends --json emits a JSON report", () => {
    const result = run("backends", "--json",);
    expect(result.exitCode,).toBe(0,);
    const parsed = safeJsonParse<{ backends?: unknown }>(result.stdout,);
    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) { expect(Array.isArray(parsed.value.backends,),).toBe(true,); }
  });

  test("config server port reaches the session token path", async () => {
    const dir = scratchDir("lolo-port-",);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request,) {
        return Response.json({
          id: "u-1",
          username: "alice",
          role: "user",
          authorization: request.headers.get("authorization",),
        },);
      },
    },);

    try {
      mkdirSync(join(dir, "port-43210",), { recursive: true, },);
      writeFileSync(join(dir, "port-43210", "session.token",), "tok-from-port\n",);
      writeFileSync(join(dir, "config.toml",), "[server]\nport = 43210\n",);
      const env: Record<string, string | undefined> = {
        ...process.env,
        LOOP_LORE_STATE_DIR: dir,
        LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`,
      };

      delete env.LOOP_LORE_INSTANCE;
      delete env.PORT;
      delete env.HOST;
      delete env.XDG_STATE_HOME;

      const result = await runAsync(["whoami", "--json",], { cwd: dir, env, },);
      expect(result.exitCode,).toBe(0,);
      const parsed = safeJsonParse<{ data?: { authorization?: string } }>(result.stdout,);
      expect(parsed.ok && parsed.value.data?.authorization,).toBe("Bearer tok-from-port",);
    } finally {
      server.stop(true,);
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  test("login and byok add prompt for secrets and warn on argv secrets", { timeout: 20_000, }, async () => {
    const dir = scratchDir("lolo-secret-",);
    const env: Record<string, string | undefined> = {
      ...process.env,
      LOOP_LORE_STATE_DIR: dir,
      LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1",
    };

    delete env.LOOP_LORE_INSTANCE;
    try {
      const loginPrompt = await runAsync(["login", "--username", "alice", "--json",], { env, stdin: "from-stdin\n", },);
      expect(loginPrompt.stderr,).toContain("Password: ",);
      expect(loginPrompt.stderr,).not.toContain("warning:",);

      const loginArgv = await runAsync(
        ["login", "--username", "alice", "--password", "on-argv", "--json",],
        { env, },
      );

      expect(loginArgv.stderr,).toContain("warning: --password",);

      const byokPrompt = await runAsync(["byok", "add", "--provider", "openai", "--json",], {
        env,
        stdin: "sk-from-stdin\n",
      },);

      expect(byokPrompt.stderr,).toContain("Password: ",);
      expect(byokPrompt.stderr,).not.toContain("needs --key",);

      const byokArgv = await runAsync(["byok", "add", "--provider", "openai", "--key", "sk-on-argv", "--json",], {
        env,
      },);

      expect(byokArgv.stderr,).toContain("warning: --key",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  },);

  test("--instance and --token values are consumed, not treated as commands", () => {
    for (
      const args of [
        ["whoami", "--instance", "cli-test", "--json",],
        ["whoami", "--token", "cli-token", "--json",],
      ]
    ) {
      const proc = Bun.spawnSync(["bun", BIN, ...args,], {
        env: { ...process.env, LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1", LOOP_LORE_NO_AUTOSTART: "1", },
      },);

      expect(proc.exitCode,).toBe(1,);
      expect(proc.stderr.toString(),).not.toContain("unknown",);
    }
  });

  test("broken config falls back to env paths instead of aborting dispatch", async () => {
    const dir = scratchDir("lolo-bad-config-",);
    const env: Record<string, string | undefined> = {
      ...process.env,
      NODE_ENV: "production",
      LOOP_LORE_STATE_DIR: dir,
      LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1",
    };

    delete env.NSFW_FLAG_REPORTER_HASH_SECRET;
    delete env.LOOP_LORE_INSTANCE;
    delete env.PORT;
    delete env.HOST;
    // Unterminated table header is invalid TOML; empty TOML is valid and would
    // exercise the happy path instead of the broken-config fallback.
    writeFileSync(join(dir, "config.toml",), "[server\n",);

    try {
      const result = await runAsync(["uninstall", "--dry-run",], { cwd: dir, env, },);
      expect(result.exitCode,).toBe(2,);
      expect(result.stdout,).toContain("uninstall plan:",);
      expect(result.stderr,).toContain("could not load config;",);
      expect(result.stderr,).toContain("not implemented — see TASK-deinstallation-scenarios-clean-removal",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  test("uninstall prints its plan then exits 2", () => {
    const result = run("uninstall", "--purge", "--dry-run",);
    expect(result.exitCode,).toBe(2,);
    expect(result.stdout,).toContain("uninstall plan:",);
    expect(result.stderr,).toContain("not implemented — see TASK-deinstallation-scenarios-clean-removal",);
  });

  test("--stream tails SSE and forwards the generation flags", async () => {
    const posted: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request,) {
        if (new URL(request.url,).pathname.includes("/generation/stream",)) {
          return new Response(
            "event: stream-update\ndata: hi\n\nevent: stream-done\ndata: {}\n\n",
            { status: 200, headers: { "Content-Type": "text/event-stream", }, },
          );
        }

        // Autostart probes /health first; only the generate POST carries the body.
        if (new URL(request.url,).pathname.endsWith("/generation/generate",)) {
          posted.push(await request.text(),);
        }

        return Response.json({ text: "done", },);
      },
    },);

    try {
      const result = await runAsync(
        [
          "generate",
          "--chat-id",
          "c",
          "--parent",
          "p",
          "--actor",
          "a",
          "--stream",
          "--prompt",
          "hi",
          "--idempotency-key",
          "k",
          "--provider",
          "openai",
          "--model",
          "m",
          "--temperature",
          "0",
          "--max-tokens",
          "16",
        ],
        { env: { ...process.env, LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`, }, },
      );

      expect(result.exitCode,).toBe(0,);
      expect(result.stdout,).toContain("hi",);
      expect(result.stderr,).not.toContain("warning: --stream ignores",);
      const body = safeJsonParse<Record<string, unknown>>(posted[0]!,);
      expect(body.ok,).toBe(true,);
      if (!body.ok) { return; }
      expect(body.value.prompt,).toEqual([{ role: "user", content: "hi", },],);
      expect(body.value.provider,).toBe("openai",);
      expect(body.value.modelId,).toBe("m",);
      expect(body.value.idempotencyKey,).toBe("k",);
    } finally {
      server.stop(true,);
    }
  });

  test("--json writes the whole error payload before exiting 1", async () => {
    const error = "x".repeat(20_000,);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({ error, }, { status: 401, },);
      },
    },);

    try {
      const result = await runAsync(["chat", "create", "--name", "x", "--json",], {
        env: { ...process.env, LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`, },
      },);

      expect(result.exitCode,).toBe(1,);
      const parsed = safeJsonParse<{ error?: string }>(result.stdout,);
      expect(parsed.ok,).toBe(true,);
      if (parsed.ok) { expect(parsed.value.error,).toBe(error,); }
    } finally {
      server.stop(true,);
    }
  });
});

describe("bin/lolo.ts admin/harness dispatch", () => {
  /** Local stub server: exercises the real subprocess without a live backend. */
  function operatorStub(
    responder: (request: Request,) => Response,
  ): {
    env: Record<string, string | undefined>;
    calls: { method: string; path: string; auth: string | null }[];
    bodies: unknown[];
    stop: () => void;
  } {
    const dir = scratchDir("lolo-operator-",);
    const calls: { method: string; path: string; auth: string | null }[] = [];
    const bodies: unknown[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request,) {
        const url = new URL(request.url,);
        calls.push({
          method: request.method,
          path: `${url.pathname}${url.search}`,
          auth: request.headers.get("authorization",),
        },);

        const bodyText = await request.text();
        const parsed = bodyText === "" ? undefined : safeJsonParse<unknown>(bodyText,);
        bodies.push(parsed === undefined ? undefined : parsed.ok ? parsed.value : bodyText,);

        return responder(request,);
      },
    },);

    return {
      env: {
        ...process.env,
        LOOP_LORE_STATE_DIR: dir,
        LOOP_LORE_INSTANCE: `operator-${Math.random().toString(36,).slice(2,)}`,
        LOOP_LORE_API_BASE_URL: `http://127.0.0.1:${server.port}`,
      },
      calls,
      bodies,
      stop() {
        server.stop(true,);
        rmSync(dir, { recursive: true, force: true, },);
      },
    };
  }

  test("admin reads hit the API with the shared token and a JSON envelope", async () => {
    const stub = operatorStub((request,) => {
      const path = new URL(request.url,).pathname;
      return Response.json(path === "/api/health" ? { status: "ok", providers: [], } : { count: 7, },);
    },);

    try {
      const health = await runAsync(["admin", "health", "--json", "--token", "tok",], { env: stub.env, },);
      expect(health.exitCode,).toBe(0,);
      const parsed = safeJsonParse<{ data?: { status?: string } }>(health.stdout,);
      expect(parsed.ok && parsed.value.data?.status,).toBe("ok",);
      expect(stub.calls[0],).toEqual({ method: "GET", path: "/api/health", auth: "Bearer tok", },);

      const users = await runAsync(
        ["admin", "users", "--page", "2", "--q", "al", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(users.exitCode,).toBe(0,);
      expect(stub.calls[1]?.path,).toBe("/api/v1/admin/users?page=2&q=al",);
    } finally {
      stub.stop();
    }
  });

  test("harness reads and confirmed mutations never boot the TUI", async () => {
    const stub = operatorStub((request,) => {
      const path = new URL(request.url,).pathname;
      return Response.json(path.includes("/cancel",) || path.includes("/approve",) ? { ok: true, } : { items: [], },);
    },);

    try {
      const runs = await runAsync(
        ["harness", "runs", "--limit", "2", "--task-type", "codex", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(runs.exitCode,).toBe(0,);
      expect(runs.stdout,).not.toContain("Show the full key map",);
      expect(stub.calls[0]?.path,).toBe("/api/v1/harness/runs?limit=2&taskType=codex",);

      const cancel = await runAsync(
        ["harness", "queue", "cancel", "turn-1", "--yes", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(cancel.exitCode,).toBe(0,);
      expect(stub.calls[1],).toEqual({
        method: "POST",
        path: "/api/v1/harness/queue/turns/turn-1/cancel",
        auth: "Bearer tok",
      },);

      const approve = await runAsync(
        ["harness", "escalations", "approve", "esc-1", "--yes", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(approve.exitCode,).toBe(0,);
      expect(stub.calls[2]?.path,).toBe("/api/v1/harness/escalations/esc-1/approve",);
      expect(stub.calls[2]?.method,).toBe("POST",);
    } finally {
      stub.stop();
    }
  });

  // hint: Logic changed on both sides. Requires understanding intent of each change.
  test("harness check report renders compact text and JSON without the TUI", { timeout: 30_000, }, async () => {
    const digest = {
      schemaVersion: 1,
      kind: "check-report-digest",
      status: "failed",
      source: {
        worktree: "wt-alpha",
        branch: "dev",
        head: "abc1234",
        gitDirty: false,
        runId: "run-2",
        reportedAt: "2026-12-31T10:00:00.000Z",
      },
      counts: { total: 65, passed: 52, skipped: 9, advisory: 1, failed: 3, },
      failedGateIds: ["gate-fail-a",],
      failedGates: [{
        name: "gate-fail-a",
        status: "failed",
        exitCode: 1,
        durationMs: 2,
        diagnostic: "alpha boom",
      },],
      advisoryFailures: ["gate-advisory",],
      truncated: false,
    };

    const stub = operatorStub((request,) => {
      const runId = new URL(request.url,).searchParams.get("runId",);
      return runId === "missing"
        ? Response.json({ error: "not found", }, { status: 404, },)
        : Response.json({ data: digest, },);
    },);

    try {
      const text = await runAsync(["harness", "check", "report", "--token", "tok",], { env: stub.env, },);
      expect(text.exitCode,).toBe(0,);
      expect(text.stdout,).toContain("check report failed: wt-alpha branch dev head abc1234",);
      expect(text.stdout,).toContain("total 65 | passed 52 | skipped 9 | advisory 1 | failed 3",);
      expect(text.stdout,).toContain("  - gate-fail-a [failed exit 1]: alpha boom",);
      expect(text.stdout,).toContain("advisory failures: gate-advisory",);
      expect(stub.calls[0],).toEqual({
        method: "GET",
        path: "/api/v1/agent/check/report",
        auth: "Bearer tok",
      },);

      const json = await runAsync(
        ["harness", "check", "report", "--latest", "--worktree", "wt-1", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(json.exitCode,).toBe(0,);
      expect(stub.calls[1]?.path,).toBe("/api/v1/agent/check/report?worktreeId=wt-1&latest=1",);
      const parsed = safeJsonParse<{ data?: { kind?: string; counts?: { failed?: number } } }>(json.stdout,);
      expect(parsed.ok && parsed.value.data?.kind,).toBe("check-report-digest",);
      expect(parsed.ok && parsed.value.data?.counts?.failed,).toBe(3,);

      const conflict = await runAsync(
        ["harness", "check", "report", "--latest", "--run-id", "run-2", "--token", "tok",],
        { env: stub.env, },
      );

      expect(conflict.exitCode,).toBe(2,);
      expect(conflict.stderr,).toContain("--latest cannot be combined with --run-id",);
      expect(stub.calls.length,).toBe(2,);

      const missing = await runAsync(
        ["harness", "check", "report", "--run-id", "missing", "--json", "--token", "tok",],
        { env: stub.env, },
      );

      expect(missing.exitCode,).toBe(1,);
      expect(stub.calls[2]?.path,).toBe("/api/v1/agent/check/report?runId=missing",);
      expect(missing.stdout,).toContain("not found",);
    } finally {
      stub.stop();
    }
  },);

  test(
    "harness P0 filters, enqueue fields, refresh and permission decisions reach their routes",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ items: [], ok: true, },));

      try {
        const runs = await runAsync(
          [
            "harness",
            "runs",
            "--model",
            "gpt-5",
            "--profile",
            "omp",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(runs.exitCode,).toBe(0,);
        expect(stub.calls[0]?.path,).toBe("/api/v1/harness/runs?model=gpt-5&profile=omp",);

        const queue = await runAsync(
          ["harness", "queue", "--status", "queued", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(queue.exitCode,).toBe(0,);
        expect(stub.calls[1]?.path,).toBe("/api/v1/harness/queue?status=queued",);

        const enqueue = await runAsync(
          [
            "harness",
            "queue",
            "enqueue",
            "--profile",
            "omp",
            "--prompt",
            "hello",
            "--chat-id",
            "c1",
            "--actor-id",
            "a1",
            "--deadline",
            "2026-12-29T12:00:00Z",
            "--worktree-ref",
            "parity-w0-1229",
            "--yes",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(enqueue.exitCode,).toBe(0,);
        expect(stub.calls[2]?.path,).toBe("/api/v1/harness/queue",);
        expect(stub.calls[2]?.method,).toBe("POST",);

        const settings = await runAsync(
          ["harness", "settings", "get", "--refresh", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(settings.exitCode,).toBe(0,);
        expect(stub.calls[3]?.path,).toBe("/api/v1/harness/settings?refresh=1",);

        const approve = await runAsync(
          ["harness", "permissions", "approve", "perm-1", "--yes", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(approve.exitCode,).toBe(0,);
        expect(stub.calls[4],).toEqual({
          method: "POST",
          path: "/api/v1/harness/permissions/perm-1/approve",
          auth: "Bearer tok",
        },);

        const deny = await runAsync(
          ["harness", "permissions", "deny", "perm-2", "--yes", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(deny.exitCode,).toBe(0,);
        expect(stub.calls[5]?.path,).toBe("/api/v1/harness/permissions/perm-2/deny",);
        expect(stub.calls[5]?.method,).toBe("POST",);
      } finally {
        stub.stop();
      }
    },
  );

  test("harness telemetry reads reach ledger, metrics and usage aggregate routes", { timeout: 30_000, }, async () => {
    const metricsText = '# TYPE harness_dispatches_total counter\nharness_dispatches_total{profile="omp"} 1\n';
    const stub = operatorStub((request,) => {
      const path = new URL(request.url,).pathname;
      if (path === "/api/v1/harness/metrics") {
        return new Response(metricsText, {
          status: 200,
          headers: { "Content-Type": "text/plain", },
        },);
      }

      if (path === "/api/v1/harness/ledger") {
        return Response.json({ items: [{ profile: "omp", dispatchesInWindow: 1, },], },);
      }

      return Response.json({ items: [{ profile: "omp", flavor: "omp", dispatchesInWindow: 1, },], },);
    },);

    try {
      const ledger = await runAsync(["harness", "ledger", "--json", "--token", "tok",], { env: stub.env, },);
      expect(ledger.exitCode,).toBe(0,);
      const ledgerParsed = safeJsonParse<{ data?: { items?: unknown[] } }>(ledger.stdout,);
      expect(ledgerParsed.ok && ledgerParsed.value.data?.items?.length,).toBe(1,);

      const metricsJson = await runAsync(["harness", "metrics", "--json", "--token", "tok",], { env: stub.env, },);
      expect(metricsJson.exitCode,).toBe(0,);
      const parsed = safeJsonParse<{ data?: string }>(metricsJson.stdout,);
      expect(parsed.ok && parsed.value.data,).toBe(metricsText,);

      const metricsHuman = await runAsync(["harness", "metrics", "--token", "tok",], { env: stub.env, },);
      expect(metricsHuman.exitCode,).toBe(0,);
      expect(metricsHuman.stdout,).toContain("harness_dispatches_total",);

      const aggregate = await runAsync(["harness", "usage", "aggregate", "--token", "tok",], { env: stub.env, },);
      expect(aggregate.exitCode,).toBe(0,);
      expect(aggregate.stdout,).toContain("omp",);

      expect(stub.calls.map((call,) => call.path),).toEqual([
        "/api/v1/harness/ledger",
        "/api/v1/harness/metrics",
        "/api/v1/harness/metrics",
        "/api/v1/harness/usage/aggregate",
      ],);
    } finally {
      stub.stop();
    }
  },);

  test(
    "harness settings profiles/ack and projects reach their routes",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ ok: true, },));

      try {
        const add = await runAsync([
          "harness",
          "settings",
          "profiles",
          "add",
          "--name",
          "omp",
          "--changes",
          '{"enabled":true}',
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(add.exitCode,).toBe(0,);
        expect(stub.calls[0],).toEqual({
          method: "POST",
          path: "/api/v1/harness/settings/profiles",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[0],).toEqual({
          action: "add",
          name: "omp",
          changes: { enabled: true, },
        },);

        const edit = await runAsync([
          "harness",
          "settings",
          "profiles",
          "edit",
          "omp",
          "--changes",
          '{"enabled":false}',
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(edit.exitCode,).toBe(0,);
        expect(stub.calls[1],).toEqual({
          method: "PUT",
          path: "/api/v1/harness/settings/profiles/omp",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[1],).toEqual({
          action: "edit",
          name: "omp",
          changes: { enabled: false, },
        },);

        const remove = await runAsync([
          "harness",
          "settings",
          "profiles",
          "delete",
          "omp",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(remove.exitCode,).toBe(0,);
        expect(stub.calls[2],).toEqual({
          method: "DELETE",
          path: "/api/v1/harness/settings/profiles/omp",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[2],).toBeUndefined();

        const ack = await runAsync([
          "harness",
          "settings",
          "nonprogramming-ack",
          "--profile",
          "omp",
          "--use",
          "nonprogramming",
          "--acknowledged",
          "true",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(ack.exitCode,).toBe(0,);
        expect(stub.calls[3],).toEqual({
          method: "PUT",
          path: "/api/v1/harness/settings/nonprogramming-ack",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[3],).toEqual({
          profile: "omp",
          use: "nonprogramming",
          acknowledged: true,
        },);

        const list = await runAsync(
          ["harness", "projects", "list", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(list.exitCode,).toBe(0,);
        expect(stub.calls[4],).toEqual({
          method: "GET",
          path: "/api/v1/projects",
          auth: "Bearer tok",
        },);

        const show = await runAsync(
          ["harness", "projects", "show", "proj-1", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(show.exitCode,).toBe(0,);
        expect(stub.calls[5],).toEqual({
          method: "GET",
          path: "/api/v1/projects/proj-1",
          auth: "Bearer tok",
        },);

        const worktrees = await runAsync(
          ["harness", "projects", "worktrees", "proj-1", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(worktrees.exitCode,).toBe(0,);
        expect(stub.calls[6],).toEqual({
          method: "GET",
          path: "/api/v1/projects/proj-1/worktrees",
          auth: "Bearer tok",
        },);

        const worktree = await runAsync(
          ["harness", "projects", "worktree", "proj-1", "tree/x", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(worktree.exitCode,).toBe(0,);
        expect(stub.calls[7],).toEqual({
          method: "GET",
          path: "/api/v1/projects/proj-1/worktrees/tree%2Fx",
          auth: "Bearer tok",
        },);

        const enrol = await runAsync([
          "harness",
          "projects",
          "enrol",
          "proj-1",
          "--instance-id",
          "inst/1",
          "--caps",
          "tools",
          "--caps",
          "thinking",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(enrol.exitCode,).toBe(0,);
        expect(stub.calls[8],).toEqual({
          method: "POST",
          path: "/api/v1/projects/proj-1/enrol",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[8],).toEqual({
          instanceId: "inst/1",
          caps: ["tools", "thinking",],
        },);

        const heartbeat = await runAsync([
          "harness",
          "projects",
          "heartbeat",
          "proj-1",
          "--instance-id",
          "inst-1",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(heartbeat.exitCode,).toBe(0,);
        expect(stub.calls[9],).toEqual({
          method: "POST",
          path: "/api/v1/projects/proj-1/heartbeat",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[9],).toEqual({ instanceId: "inst-1", },);

        const revoke = await runAsync([
          "harness",
          "projects",
          "delete",
          "proj-1",
          "--instance-id",
          "inst/1",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(revoke.exitCode,).toBe(0,);
        expect(stub.calls[10],).toEqual({
          method: "DELETE",
          path: "/api/v1/projects/proj-1/enrol?instanceId=inst%2F1",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[10],).toBeUndefined();

        const instances = await runAsync(
          ["harness", "projects", "instances", "proj-1", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(instances.exitCode,).toBe(0,);
        expect(stub.calls[11],).toEqual({
          method: "GET",
          path: "/api/v1/projects/proj-1/instances",
          auth: "Bearer tok",
        },);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    "harness transcripts reads, preview, import and import lookup reach their routes",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ ok: true, },));

      try {
        const sources = await runAsync(
          ["harness", "transcripts", "sources", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(sources.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "GET",
          path: "/api/v1/harness/transcripts/sources",
          auth: "Bearer tok",
        },);

        const sessions = await runAsync([
          "harness",
          "transcripts",
          "sessions",
          "--source",
          "omp",
          "--limit",
          "5",
          "--cursor",
          "a/b",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(sessions.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,)?.path,).toBe(
          "/api/v1/harness/transcripts/sessions?source=omp&limit=5&cursor=a%2Fb",
        );

        const preview = await runAsync([
          "harness",
          "transcripts",
          "preview",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--session-id",
          "s1",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(preview.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "POST",
          path: "/api/v1/harness/transcripts/preview",
          auth: "Bearer tok",
        },);

        expect(stub.bodies.at(-1,),).toEqual({
          source: "omp",
          locator: "/tmp/x.jsonl",
          sessionId: "s1",
        },);

        const readCount = stub.calls.length;
        const noYes = await runAsync([
          "harness",
          "transcripts",
          "import",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(noYes.exitCode,).toBe(2,);
        expect(noYes.stderr,).toContain("--yes",);
        expect(stub.calls,).toHaveLength(readCount,);

        const imported = await runAsync([
          "harness",
          "transcripts",
          "import",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--yes",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(imported.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "POST",
          path: "/api/v1/harness/transcripts/import",
          auth: "Bearer tok",
        },);

        expect(stub.bodies.at(-1,),).toEqual({ source: "omp", locator: "/tmp/x.jsonl", },);

        const lookup = await runAsync(
          ["harness", "transcripts", "imports", "imp/1", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(lookup.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "GET",
          path: "/api/v1/harness/transcripts/imports/imp%2F1",
          auth: "Bearer tok",
        },);
      } finally {
        stub.stop();
      }
    },
  );

  test("invalid P0 filter values and missing --yes exit 2 before any request", { timeout: 30_000, }, async () => {
    const stub = operatorStub(() => Response.json({ ok: true, },));

    try {
      for (
        const args of [
          ["harness", "queue", "--status", "bogus", "--json",],
          [
            "harness",
            "queue",
            "enqueue",
            "--profile",
            "omp",
            "--prompt",
            "hi",
            "--chat-id",
            "c1",
            "--actor-id",
            "a1",
            "--deadline",
            "not-a-date",
            "--yes",
            "--json",
          ],
          ["harness", "permissions", "approve", "perm-1", "--json",],
          ["harness", "permissions", "deny", "perm-2", "--json",],
        ]
      ) {
        const result = await runAsync(args, { env: stub.env, },);
        expect(result.exitCode,).toBe(2,);
        expect(result.stderr,).toMatch(/^error: [\x00-\x7F]+/,);
      }

      expect(stub.calls,).toHaveLength(0,);
    } finally {
      stub.stop();
    }
  },);

  test("mutations without --yes exit 2 before any request", { timeout: 30_000, }, async () => {
    const stub = operatorStub(() => Response.json({ ok: true, },));

    try {
      for (
        const args of [
          ["harness", "queue", "cancel", "turn-1", "--json",],
          ["harness", "escalations", "deny", "esc-1", "--json",],
          ["harness", "settings", "profiles", "add", "--name", "omp", "--json",],
          ["harness", "settings", "profiles", "edit", "omp", "--json",],
          ["harness", "settings", "profiles", "delete", "omp", "--json",],
          [
            "harness",
            "settings",
            "nonprogramming-ack",
            "--profile",
            "omp",
            "--use",
            "nonprogramming",
            "--acknowledged",
            "true",
            "--json",
          ],
          ["harness", "projects", "enrol", "proj-1", "--instance-id", "i-1", "--json",],
          ["harness", "projects", "heartbeat", "proj-1", "--instance-id", "i-1", "--json",],
          ["harness", "projects", "delete", "proj-1", "--instance-id", "i-1", "--json",],
        ]
      ) {
        const result = await runAsync(args, { env: stub.env, },);
        expect(result.exitCode,).toBe(2,);
        expect(result.stderr,).toContain("--yes",);
      }

      expect(stub.calls,).toHaveLength(0,);
    } finally {
      stub.stop();
    }
  },);

  test("API errors keep the JSON envelope, human errors go to stderr", async () => {
    const stub = operatorStub(() => Response.json({ error: "forbidden", }, { status: 403, },));

    try {
      const json = await runAsync(["admin", "stats", "--json", "--token", "tok",], { env: stub.env, },);
      expect(json.exitCode,).toBe(1,);
      const parsed = safeJsonParse<{ error?: string }>(json.stdout,);
      expect(parsed.ok && parsed.value.error,).toBe("forbidden",);

      const human = await runAsync(["harness", "stats", "--token", "tok",], { env: stub.env, },);
      expect(human.exitCode,).toBe(1,);
      expect(human.stderr,).toContain("error: forbidden",);
    } finally {
      stub.stop();
    }
  });

  test("human output stays flat and readable without --json", async () => {
    const stub = operatorStub(() => Response.json({ status: "ok", uptime: 3, },));

    try {
      const result = await runAsync(["admin", "health", "--token", "tok",], { env: stub.env, },);
      expect(result.exitCode,).toBe(0,);
      expect(result.stdout,).toContain("status: ok",);
      expect(result.stdout,).toContain("uptime: 3",);
    } finally {
      stub.stop();
    }
  });

  test(
    "human harness output uses semantic glyphs while JSON and pipes stay PUA-free",
    { timeout: 30_000, },
    async () => {
      const runsBody = {
        items: [
          {
            runId: "run-1",
            result: "ok",
            taskType: "codex",
            model: "gpt-5",
            durationMs: 1200,
            tokensIn: 10,
            tokensOut: 5,
            task: "Fix it",
          },
          {
            runId: "run-2",
            result: "error",
            taskType: "chat",
            model: "mini",
            durationMs: 300,
            tokensIn: 1,
            tokensOut: 2,
            task: "Break it",
          },
        ],
      };

      const stub = operatorStub((request,) => {
        const path = new URL(request.url,).pathname;
        if (path === "/api/v1/harness/runs") { return Response.json(runsBody,); }
        if (path === "/api/v1/harness/queue") {
          return Response.json({
            items: [{ id: "t1", profile: "p", status: "failed", priority: 2, chatId: "c1", prompt: "secret", },],
          },);
        }

        if (path === "/api/v1/harness/escalations") {
          return Response.json({
            items: [{ id: "e1", kind: "repo-access", subjectId: "s", targetPath: "/tmp/x", rationale: "need", },],
          },);
        }

        if (path === "/api/v1/harness/reports") {
          return Response.json({
            items: [{
              id: "r1",
              source: "harness",
              category: "timeout",
              tool: "codex",
              count: 2,
              detail: "timed out",
            },],
            total: 1,
          },);
        }

        if (path === "/api/v1/harness/stats") {
          return Response.json({
            totals: { runs: 2, failures: 0, avgMs: 10, tokensIn: 3, tokensOut: 1, costUsd: 0.01, },
            byModel: [],
            byTaskType: [],
            byPattern: [],
            toolingGaps: [],
          },);
        }

        if (path === "/api/v1/harness/usage") {
          return Response.json({
            items: [{ profile: "omp", breakerOpen: false, breakerTrips: 0, breakerCooldownRemainingMs: 0, },],
          },);
        }

        if (path === "/api/v1/harness/permissions") {
          return Response.json({
            items: [{
              id: "perm-1",
              profile: "omp",
              tool: "fs/read",
              input: { secret: "s3cr3t", },
              cwd: "/tmp",
              arrival: 1,
            },],
          },);
        }

        if (path === "/api/v1/harness/models") {
          return Response.json({
            items: [{ profile: "omp", harness: "omp", model: "gpt-5", source: "harness", capabilities: null, },],
          },);
        }

        if (path === "/api/v1/harness/settings") {
          return Response.json({
            enabled: true,
            profiles: [{
              name: "omp",
              flavor: "omp",
              enabled: true,
              availability: { available: true, version: "1", },
            },],
          },);
        }

        return Response.json({ error: "not found", }, { status: 404, },);
      },);

      const baseEnv: Record<string, string> = {};
      for (const [key, value,] of Object.entries(stub.env,)) {
        if (value === undefined) { continue; }
        if (["LC_ALL", "LC_CTYPE", "LANG", "LOOP_LORE_SYMBOLS", "NO_COLOR",].includes(key,)) { continue; }
        baseEnv[key] = value;
      }

      const env = (overrides: Record<string, string> = {},) => ({
        ...baseEnv,
        // runAsync merges process.env first, so blank these to clear inherited locale pins.
        LC_ALL: "",
        LC_CTYPE: "",
        LOOP_LORE_SYMBOLS: "",
        LANG: "en_US.UTF-8",
        ...overrides,
      });

      try {
        const utf = await runAsync(["harness", "runs", "--token", "tok",], { env: env(), },);
        expect(utf.exitCode,).toBe(0,);
        expect(utf.stdout,).toContain("✔ run-1",);
        expect(utf.stdout,).toContain("✘ run-2",);
        expect(utf.stdout,).not.toMatch(/[\uE000-\uF8FF]/,);

        const queue = await runAsync(["harness", "queue", "--token", "tok",], { env: env(), },);
        expect(queue.exitCode,).toBe(0,);
        expect(queue.stdout,).toContain("⚠ t1",);
        expect(queue.stdout,).not.toContain("secret",);

        const escalations = await runAsync(["harness", "escalations", "--token", "tok",], { env: env(), },);
        expect(escalations.exitCode,).toBe(0,);
        expect(escalations.stdout,).toContain("⚠ e1",);

        const reports = await runAsync(["harness", "reports", "list", "--token", "tok",], { env: env(), },);
        expect(reports.exitCode,).toBe(0,);
        expect(reports.stdout,).toContain("• r1",);

        const stats = await runAsync(["harness", "stats", "--token", "tok",], { env: env(), },);
        expect(stats.exitCode,).toBe(0,);
        expect(stats.stdout,).toContain("✔ totals",);

        const usage = await runAsync(["harness", "usage", "--token", "tok",], { env: env(), },);
        expect(usage.exitCode,).toBe(0,);
        expect(usage.stdout,).toContain("✔ omp",);

        const permissions = await runAsync(["harness", "permissions", "--token", "tok",], { env: env(), },);
        expect(permissions.exitCode,).toBe(0,);
        expect(permissions.stdout,).toContain("⚠ perm-1",);
        expect(permissions.stdout,).not.toContain("s3cr3t",);

        const models = await runAsync(["harness", "models", "--token", "tok",], { env: env(), },);
        expect(models.exitCode,).toBe(0,);
        expect(models.stdout,).toContain("✔ omp/omp",);

        const settings = await runAsync(["harness", "settings", "get", "--token", "tok",], { env: env(), },);
        expect(settings.exitCode,).toBe(0,);
        expect(settings.stdout,).toContain("[x] harness enabled",);

        const ascii = await runAsync(["harness", "runs", "--token", "tok",], { env: env({ LANG: "C", },), },);
        expect(ascii.exitCode,).toBe(0,);
        expect(ascii.stdout,).toContain("+ run-1",);
        expect(ascii.stdout,).toContain("x run-2",);
        expect(ascii.stdout,).toMatch(/^[\x00-\x7F]*$/,);

        const nerd = await runAsync(
          ["harness", "runs", "--token", "tok",],
          { env: env({ LOOP_LORE_SYMBOLS: "nerd", },), },
        );

        expect(nerd.exitCode,).toBe(0,);
        expect(nerd.stdout,).toContain("\uf00c run-1",);
        expect(nerd.stdout,).toContain("\uf00d run-2",);

        const json = await runAsync(
          ["harness", "runs", "--json", "--token", "tok",],
          { env: env({ LOOP_LORE_SYMBOLS: "nerd", },), },
        );

        expect(json.exitCode,).toBe(0,);
        const parsed = safeJsonParse<{ data?: { items?: { runId?: string }[] } }>(json.stdout,);
        expect(parsed.ok && parsed.value.data?.items?.[0]?.runId,).toBe("run-1",);
        expect(json.stdout,).not.toMatch(/[\uE000-\uF8FF]/,);

        const asciiSettings = await runAsync(
          ["harness", "settings", "get", "--token", "tok",],
          { env: env({ LANG: "C", },), },
        );

        expect(asciiSettings.exitCode,).toBe(0,);
        expect(asciiSettings.stdout,).toMatch(/^[\x00-\x7F]*$/,);

        const jsonSettings = await runAsync(
          ["harness", "settings", "get", "--json", "--token", "tok",],
          { env: env({ LOOP_LORE_SYMBOLS: "nerd", },), },
        );

        expect(jsonSettings.exitCode,).toBe(0,);
        expect(jsonSettings.stdout,).not.toMatch(/[\uE000-\uF8FF]/,);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    "harness turn cancel metadata and reports post flags build exact bodies",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ ok: true, },));

      try {
        const cancel = await runAsync(
          [
            "harness",
            "turn",
            "cancel",
            "turn/1",
            "--chat-id",
            "chat-1",
            "--reason",
            "stop",
            "--source",
            "cli",
            "--detail",
            "context",
            "--yes",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(cancel.exitCode,).toBe(0,);
        expect(stub.calls[0],).toEqual({
          method: "POST",
          path: "/api/v1/harness/turns/turn%2F1/cancel",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[0],).toEqual({
          chatId: "chat-1",
          reason: "stop",
          source: "cli",
          detail: "context",
        },);

        const posted = await runAsync(
          [
            "harness",
            "reports",
            "post",
            "--body",
            jsonStringifyOr({
              source: "check",
              category: "tooling_failure",
              tool: "old",
              detail: "from body",
              attempt: 1,
            },),
            "--source",
            "harness",
            "--tool",
            "new",
            "--attempt",
            "2",
            "--max-attempts",
            "3",
            "--duration-ms",
            "15",
            "--profile",
            "omp",
            "--branch",
            "dev",
            "--git-sha",
            "abc123",
            "--dedupe-key",
            "k1",
            "--yes",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(posted.exitCode,).toBe(0,);
        expect(stub.calls[1],).toEqual({
          method: "POST",
          path: "/api/v1/harness/reports",
          auth: "Bearer tok",
        },);

        expect(stub.bodies[1],).toEqual({
          source: "harness",
          category: "tooling_failure",
          tool: "new",
          detail: "from body",
          attempt: 2,
          max_attempts: 3,
          duration_ms: 15,
          profile: "omp",
          branch: "dev",
          git_sha: "abc123",
          dedupe_key: "k1",
        },);

        const flagOnly = await runAsync(
          [
            "harness",
            "reports",
            "post",
            "--source",
            "harness",
            "--category",
            "retry_exhausted",
            "--tool",
            "bun",
            "--detail",
            "boom",
            "--yes",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(flagOnly.exitCode,).toBe(0,);
        expect(stub.bodies[2],).toEqual({
          source: "harness",
          category: "retry_exhausted",
          tool: "bun",
          detail: "boom",
        },);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    "harness reports post rejects missing fields, bad integers and missing --yes before HTTP",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ ok: true, },));

      try {
        const cases = [
          {
            args: [
              "harness",
              "reports",
              "post",
              "--source",
              "harness",
              "--yes",
              "--json",
              "--token",
              "tok",
            ],
            stderr: "reports post needs --body or --source/--category/--tool/--detail",
          },
          {
            args: [
              "harness",
              "reports",
              "post",
              "--body",
              jsonStringifyOr({
                source: "harness",
                category: "tooling_failure",
                tool: "bun",
                detail: "",
              },),
              "--yes",
              "--json",
              "--token",
              "tok",
            ],
            stderr: "reports post needs --body or --source/--category/--tool/--detail",
          },
          {
            args: [
              "harness",
              "reports",
              "post",
              "--source",
              "harness",
              "--category",
              "tooling_failure",
              "--tool",
              "bun",
              "--detail",
              "boom",
              "--attempt",
              "one",
              "--yes",
              "--json",
              "--token",
              "tok",
            ],
            stderr: "--attempt must be an integer",
          },
          {
            args: [
              "harness",
              "reports",
              "post",
              "--source",
              "harness",
              "--category",
              "tooling_failure",
              "--tool",
              "bun",
              "--detail",
              "boom",
              "--duration-ms",
              "1.5",
              "--yes",
              "--json",
              "--token",
              "tok",
            ],
            stderr: "--duration-ms must be an integer",
          },
          {
            args: [
              "harness",
              "reports",
              "post",
              "--source",
              "harness",
              "--category",
              "tooling_failure",
              "--tool",
              "bun",
              "--detail",
              "boom",
              "--json",
              "--token",
              "tok",
            ],
            stderr: "--yes",
          },
        ];

        for (const testCase of cases) {
          const result = await runAsync(testCase.args, { env: stub.env, },);
          expect(result.exitCode,).toBe(2,);
          expect(result.stderr,).toContain(testCase.stderr,);
        }

        expect(stub.calls,).toHaveLength(0,);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    "harness stream prints one JSON line per frame and validates bounds before HTTP",
    { timeout: 30_000, },
    async () => {
      const frames = [
        'event: jobs\ndata: {"items":[]}\n\n',
        'event: run\ndata: {"runId":"r1"}\n\n',
        'event: ping\ndata: {"t":1}\n\n',
      ].join("",);

      const stub = operatorStub((request,) => {
        const path = new URL(request.url,).pathname;
        if (path === "/api/v1/harness/stream") {
          return new Response(frames, {
            status: 200,
            headers: { "Content-Type": "text/event-stream", },
          },);
        }

        return Response.json({ ok: true, },);
      },);

      try {
        const streamed = await runAsync(
          ["harness", "stream", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(streamed.exitCode,).toBe(0,);
        expect(streamed.stdout,).not.toContain("Show the full key map",);
        const lines = streamed.stdout.trim().split("\n",);
        expect(lines,).toHaveLength(3,);
        const parsedLines = lines.map((line,) => safeJsonParse<unknown>(line,));
        expect(parsedLines.every((line,) => line.ok),).toBe(true,);
        expect(parsedLines.map((line,) => line.ok ? line.value : undefined),).toEqual([
          { event: "jobs", data: { items: [], }, },
          { event: "run", data: { runId: "r1", }, },
          { event: "ping", data: { t: 1, }, },
        ],);

        expect(stub.calls[0]?.path,).toBe("/api/v1/harness/stream",);
        expect(stub.calls[0]?.auth,).toBe("Bearer tok",);

        const bounded = await runAsync(
          ["harness", "stream", "--max-frames", "2", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(bounded.exitCode,).toBe(0,);
        const boundedLines = bounded.stdout.trim().split("\n",);
        expect(boundedLines,).toHaveLength(2,);
        const boundedParsed = safeJsonParse<unknown>(boundedLines[0]!,);
        expect(boundedParsed.ok && boundedParsed.value,).toEqual({ event: "jobs", data: { items: [], }, },);

        const human = await runAsync(
          ["harness", "stream", "--max-frames", "1", "--token", "tok",],
          { env: stub.env, },
        );

        expect(human.exitCode,).toBe(0,);
        expect(human.stdout,).toBe('jobs: {"items":[]}\n',);

        const requestCount = stub.calls.length;
        for (
          const testCase of [
            {
              args: ["harness", "stream", "--max-frames", "0", "--json", "--token", "tok",],
              error: "error: --max-frames must be a positive integer",
            },
            {
              args: ["harness", "stream", "--max-frames", "abc", "--json", "--token", "tok",],
              error: "error: --max-frames must be a positive integer",
            },
            {
              args: ["harness", "stream", "--timeout", "0", "--json", "--token", "tok",],
              error: "error: --timeout must be a positive integer",
            },
            {
              args: ["harness", "stream", "--timeout", "nope", "--json", "--token", "tok",],
              error: "error: --timeout must be a positive integer",
            },
          ]
        ) {
          const invalid = await runAsync(testCase.args, { env: stub.env, },);
          expect(invalid.exitCode,).toBe(2,);
          expect(invalid.stderr,).toContain(testCase.error,);
        }

        expect(stub.calls,).toHaveLength(requestCount,);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    // hint: Logic changed on both sides. Requires understanding intent of each change.
    "harness doctor probes read endpoints read-only and prints a grouped envelope",
    { timeout: 30_000, },
    async () => {
      const stateDir = scratchDir("lolo-doctor-state-",);
      const cwdDir = scratchDir("lolo-doctor-cwd-",);
      const gpgDir = scratchDir("lolo-doctor-gpg-",);
      const stub = operatorStub((request,) => {
        const path = new URL(request.url,).pathname;
        switch (path) {
          case "/api/v1/harness/settings":
            return Response.json({
              enabled: true,
              bootEnabled: true,
              runtimeComposed: true,
              repoAccessEnabled: false,
              profiles: [{ name: "omp", flavor: "omp", enabled: true, },],
            },);
          case "/api/v1/harness/models":
            return Response.json({
              items: [{ profile: "omp", harness: "omp", model: "m1", source: "harness", },],
            },);
          case "/api/v1/harness/usage":
            return Response.json({
              items: [{
                profile: "omp",
                breakerOpen: false,
                breakerTrips: 0,
                breakerCooldownRemainingMs: 0,
                tokensPerDayCap: null,
                rpmCap: null,
              },],
            },);
          case "/api/v1/harness/stats":
            return Response.json({ totals: { runs: 2, failures: 0, costUsd: 0.01, tokensIn: 1, tokensOut: 2, }, },);
          case "/api/v1/harness/queue":
            return Response.json({
              items: [],
              occupancy: { shared: { inUse: 0, ceiling: 2, }, byProfile: [], },
            },);
          case "/api/v1/harness/runs":
            return Response.json({
              items: [{ runId: "run-1", result: "ok", taskType: "chat", durationMs: 120, },],
            },);
          default:
            return Response.json({ error: "not found", }, { status: 404, },);
        }
      },);

      try {
        const result = await runAsync(["harness", "doctor", "--json", "--token", "tok",], {
          cwd: cwdDir,
          env: {
            ...stub.env,
            LOOP_LORE_STATE_DIR: stateDir,
            HOME: cwdDir,
            GNUPGHOME: gpgDir,
          },
        },);

        expect(result.stdout,).not.toContain("Show the full key map",);
        const parsed = safeJsonParse<{
          data?: {
            ok?: boolean;
            generatedAt?: string;
            checks?: { group: string; id: string; status: string; detail: string }[];
          };
        }>(result.stdout,);

        expect(parsed.ok,).toBe(true,);
        if (parsed.ok) {
          const data = parsed.value.data;
          expect(data?.ok,).toBe(result.exitCode === 0,);
          expect(data?.generatedAt,).toBeTruthy();
          const checks = data?.checks ?? [];
          expect(checks.map((entry,) => entry.group),).toEqual([
            "runtime",
            "profiles",
            "usage",
            "queue",
            "queue",
            "queue",
            "local",
            "local",
            "local",
            "local",
          ],);

          const byId = (id: string,) => checks.find((entry,) => entry.id === id);
          expect(byId("settings",)?.status,).toBe("ok",);
          expect(byId("models",)?.status,).toBe("ok",);
          expect(byId("usage",)?.status,).toBe("ok",);
          expect(byId("queue",)?.status,).toBe("ok",);
          expect(byId("stats",)?.status,).toBe("ok",);
          expect(byId("last-run",)?.status,).toBe("ok",);
          expect(byId("check-report",)?.status,).toBe("skipped",);
          expect(byId("check-report",)?.detail,).toContain("no check report at .tmp/check-report.json",);
          expect(byId("disk",)?.status,).not.toBe("skipped",);
          expect(byId("exec-log",)?.status,).toBe("skipped",);
        }

        expect(stub.calls.map((call,) => call.path),).toEqual([
          "/api/v1/harness/settings?refresh=1",
          "/api/v1/harness/models",
          "/api/v1/harness/usage",
          "/api/v1/harness/stats",
          "/api/v1/harness/queue?limit=20",
          "/api/v1/harness/runs?limit=10",
        ],);

        expect(stub.calls.every((call,) => call.method === "GET" && call.auth === "Bearer tok"),).toBe(true,);
        expect(readdirSync(stateDir,),).toEqual([],);
        expect(readdirSync(cwdDir,).filter((name,) => name !== ".bun"),).toEqual([],);
      } finally {
        stub.stop();
        rmSync(stateDir, { recursive: true, force: true, },);
        rmSync(cwdDir, { recursive: true, force: true, },);
        rmSync(gpgDir, { recursive: true, force: true, },);
      }
    },
  );

  test(
    "harness doctor surfaces 403 and 503 degradation through JSON and exit code",
    { timeout: 30_000, },
    async () => {
      const stateDir = scratchDir("lolo-doctor-state-",);
      const cwdDir = scratchDir("lolo-doctor-cwd-",);
      const gpgDir = scratchDir("lolo-doctor-gpg-",);
      let status = 403;
      const stub = operatorStub(() => Response.json({ error: "denied Bearer doctor-secret", }, { status, },));
      const env = {
        ...stub.env,
        LOOP_LORE_STATE_DIR: stateDir,
        HOME: cwdDir,
        GNUPGHOME: gpgDir,
      };

      try {
        const denied = await runAsync(["harness", "doctor", "--json", "--token", "tok",], {
          cwd: cwdDir,
          env,
        },);

        expect(denied.exitCode,).toBe(1,);
        expect(denied.stdout,).not.toContain("doctor-secret",);
        const deniedParsed = safeJsonParse<{
          data?: { ok?: boolean; checks?: { id: string; status: string; detail: string }[] };
        }>(denied.stdout,);

        expect(deniedParsed.ok,).toBe(true,);
        if (deniedParsed.ok) {
          expect(deniedParsed.value.data?.ok,).toBe(false,);
          const httpIds = new Set(["settings", "models", "usage", "stats", "queue", "last-run",],);
          const httpChecks = (deniedParsed.value.data?.checks ?? []).filter((entry,) => httpIds.has(entry.id,));
          expect(httpChecks,).toHaveLength(6,);
          expect(
            httpChecks.every((entry,) => entry.status === "fail" && entry.detail.includes("unauthorized",)),
          ).toBe(true,);

          expect(denied.stdout,).not.toContain("profiles 0",);
        }

        status = 503;
        stub.calls.length = 0;
        const notComposed = await runAsync(["harness", "doctor", "--json", "--token", "tok",], {
          cwd: cwdDir,
          env,
        },);

        const notComposedParsed = safeJsonParse<{
          data?: { ok?: boolean; checks?: { id: string; status: string; detail: string }[] };
        }>(notComposed.stdout,);

        expect(notComposedParsed.ok,).toBe(true,);
        if (notComposedParsed.ok) {
          const data = notComposedParsed.value.data;
          expect(notComposed.exitCode,).toBe(data?.ok ? 0 : 1,);
          expect(data?.ok,).toBe(true,);
          const httpIds = new Set(["settings", "models", "usage", "stats", "queue", "last-run",],);
          const httpChecks = (data?.checks ?? []).filter((entry,) => httpIds.has(entry.id,));
          expect(httpChecks,).toHaveLength(6,);
          expect(
            httpChecks.every((entry,) => entry.status === "skipped" && entry.detail.includes("not composed",)),
          ).toBe(true,);

          expect(notComposed.stdout,).not.toContain("0 model(s)",);
          expect(notComposed.stdout,).not.toContain("runs 0",);
        }

        expect(notComposed.stdout,).not.toContain("Show the full key map",);
      } finally {
        stub.stop();
        rmSync(stateDir, { recursive: true, force: true, },);
        rmSync(cwdDir, { recursive: true, force: true, },);
        rmSync(gpgDir, { recursive: true, force: true, },);
      }
    },
  );

  test(
    "harness transcripts search and export reach their routes and write bounded output",
    { timeout: 30_000, },
    async () => {
      const exportContent = '{"type":"session"}\n';
      const stub = operatorStub((request,) => {
        const path = new URL(request.url,).pathname;
        if (path === "/api/v1/harness/transcripts/search") {
          return Response.json({
            search: {
              scope: "all",
              results: [],
              total: 0,
              limit: 20,
              truncated: false,
              capped: false,
              scannedSessions: 0,
              scannedTurns: 0,
            },
          },);
        }

        if (path === "/api/v1/harness/transcripts/export") {
          return Response.json({
            export: {
              source: "omp",
              format: "jsonl",
              content: exportContent,
              bytes: exportContent.length,
              truncated: false,
              capped: false,
            },
          },);
        }

        return Response.json({ ok: true, },);
      },);

      const outDir = scratchDir("lolo-transcript-export-",);
      const outPath = join(outDir, "export.jsonl",);

      try {
        const search = await runAsync([
          "harness",
          "transcripts",
          "search",
          "--query",
          "hello",
          "--source",
          "omp",
          "--session-id",
          "s1",
          "--scope",
          "all",
          "--limit",
          "5",
          "--case-sensitive",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(search.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "POST",
          path: "/api/v1/harness/transcripts/search",
          auth: "Bearer tok",
        },);

        expect(stub.bodies.at(-1,),).toEqual({
          query: "hello",
          source: "omp",
          sessionId: "s1",
          scope: "all",
          limit: 5,
          caseSensitive: true,
        },);

        const stdoutExport = await runAsync([
          "harness",
          "transcripts",
          "export",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--format",
          "jsonl",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(stdoutExport.exitCode,).toBe(0,);
        expect(stdoutExport.stdout,).toBe(exportContent,);
        expect(stub.calls.at(-1,),).toEqual({
          method: "POST",
          path: "/api/v1/harness/transcripts/export",
          auth: "Bearer tok",
        },);

        expect(stub.bodies.at(-1,),).toEqual({
          source: "omp",
          locator: "/tmp/x.jsonl",
          format: "jsonl",
        },);

        const markdownExport = await runAsync([
          "harness",
          "transcripts",
          "export",
          "--source",
          "omp",
          "--session-id",
          "s1",
          "--format",
          "markdown",
          "--include-children",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(markdownExport.exitCode,).toBe(0,);
        expect(stub.bodies.at(-1,),).toEqual({
          source: "omp",
          sessionId: "s1",
          format: "markdown",
          includeChildren: true,
        },);

        const callCountBeforeNoYes = stub.calls.length;
        const noYes = await runAsync([
          "harness",
          "transcripts",
          "export",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--out",
          outPath,
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(noYes.exitCode,).toBe(2,);
        expect(noYes.stderr,).toContain("--yes",);
        expect(stub.calls,).toHaveLength(callCountBeforeNoYes,);

        const yesOut = await runAsync([
          "harness",
          "transcripts",
          "export",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--out",
          outPath,
          "--yes",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(yesOut.exitCode,).toBe(0,);
        expect(readFileSync(outPath, "utf8",),).toBe(exportContent,);
        expect(yesOut.stdout,).toBe(`${outPath}\n`,);
      } finally {
        stub.stop();
        rmSync(outDir, { recursive: true, force: true, },);
      }
    },
  );

  test(
    "harness transcripts search and export surface route errors",
    { timeout: 30_000, },
    async () => {
      const stub = operatorStub(() => Response.json({ error: "transcripts disabled", }, { status: 503, },));

      try {
        const searchError = await runAsync([
          "harness",
          "transcripts",
          "search",
          "--query",
          "hello",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(searchError.exitCode,).toBe(1,);
        expect(searchError.stdout,).toContain("transcripts disabled",);

        const exportError = await runAsync([
          "harness",
          "transcripts",
          "export",
          "--source",
          "omp",
          "--locator",
          "/tmp/x.jsonl",
          "--format",
          "bogus",
          "--json",
          "--token",
          "tok",
        ], { env: stub.env, },);

        expect(exportError.exitCode,).toBe(1,);
        expect(exportError.stdout,).toContain("transcripts disabled",);
        expect(stub.bodies.at(-1,),).toEqual({
          source: "omp",
          locator: "/tmp/x.jsonl",
          format: "bogus",
        },);
      } finally {
        stub.stop();
      }
    },
  );

  test(
    "harness worktrees prints compact/JSON status and preflight, validates action, and exposes help",
    { timeout: 30_000, },
    async () => {
      const statusBody = {
        repoRoot: "/repo",
        base: "dev",
        gpg: { state: "warm", },
        slots: { busy: false, },
        worktrees: [{
          name: "feature-1",
          state: "dirty",
          branch: "feature-1",
          ahead: 2,
          behind: 1,
          dirty: { total: 3, },
          lastCheck: { passed: true, },
          ledger: { lastAt: "2026-12-31T00:00:00.000Z", },
          nextAction: "commit or stash uncommitted changes in feature-1 before finalize",
        },],
      };

      const preflightBody = {
        ok: false,
        state: "dirty",
        action: "finalize",
        target: { kind: "worktree", name: "feature-1", },
        blockers: [{ state: "dirty", message: "worktree has 3 uncommitted change(s)", },],
        warnings: [],
        nextAction: "commit or stash uncommitted changes in feature-1 before finalize",
      };

      const stub = operatorStub((request,) => {
        const url = new URL(request.url,);
        if (url.pathname === "/api/v1/agent/worktrees/status") {
          if (url.searchParams.get("worktree",) === "missing") {
            return Response.json({ error: "unknown or foreign worktree", }, { status: 404, },);
          }

          return Response.json({ data: statusBody, },);
        }

        if (url.pathname === "/api/v1/agent/worktrees/preflight") {
          return Response.json({ data: preflightBody, },);
        }

        return Response.json({ error: "not found", }, { status: 404, },);
      },);

      try {
        const jsonStatus = await runAsync(
          ["harness", "worktrees", "--worktree", "feature-1", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(jsonStatus.exitCode,).toBe(0,);
        expect(stub.calls[0],).toMatchObject({
          method: "GET",
          path: "/api/v1/agent/worktrees/status?worktree=feature-1",
          auth: "Bearer tok",
        },);

        const parsedStatus = safeJsonParse<{ data?: { worktrees?: unknown[] } }>(jsonStatus.stdout,);
        expect(parsedStatus.ok && parsedStatus.value.data?.worktrees?.length,).toBe(1,);

        const humanStatus = await runAsync(["harness", "worktrees", "--token", "tok",], { env: stub.env, },);
        expect(humanStatus.exitCode,).toBe(0,);
        expect(humanStatus.stdout,).toContain("repo: /repo  base: dev  gpg: warm  slots: free",);
        expect(humanStatus.stdout,).toContain(
          "dirty  feature-1  branch=feature-1  +2/-1  dirty:3  check=pass  ledger=2026-12-31T00:00:00.000Z",
        );

        expect(humanStatus.stdout,).toContain("next: commit or stash uncommitted changes",);

        const humanPreflight = await runAsync(
          ["harness", "worktrees", "preflight", "--worktree", "feature-1", "--token", "tok",],
          { env: stub.env, },
        );

        expect(humanPreflight.exitCode,).toBe(0,);
        expect(humanPreflight.stdout,).toContain(
          "preflight: refused  state=dirty  action=finalize  target=feature-1",
        );

        expect(humanPreflight.stdout,).toContain(
          "blocker: dirty: worktree has 3 uncommitted change(s)",
        );

        expect(stub.calls.at(-1,)?.path,).toBe(
          "/api/v1/agent/worktrees/preflight?worktree=feature-1",
        );

        const jsonPreflight = await runAsync(
          [
            "harness",
            "worktrees",
            "preflight",
            "--branch",
            "new-x",
            "--action",
            "spawn",
            "--base",
            "dev",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(jsonPreflight.exitCode,).toBe(0,);
        expect(stub.calls.at(-1,)?.path,).toBe(
          "/api/v1/agent/worktrees/preflight?branch=new-x&action=spawn&base=dev",
        );

        const missing = await runAsync(
          ["harness", "worktrees", "--worktree", "missing", "--json", "--token", "tok",],
          { env: stub.env, },
        );

        expect(missing.exitCode,).toBe(1,);
        const missingBody = safeJsonParse<{ error?: string }>(missing.stdout,);
        expect(missingBody.ok && missingBody.value.error,).toBe("unknown or foreign worktree",);

        const missingHuman = await runAsync(
          ["harness", "worktrees", "--worktree", "missing", "--token", "tok",],
          { env: stub.env, },
        );

        expect(missingHuman.exitCode,).toBe(1,);
        expect(missingHuman.stderr,).toContain("unknown or foreign worktree",);

        const callsBeforeInvalid = stub.calls.length;
        const badAction = await runAsync(
          [
            "harness",
            "worktrees",
            "preflight",
            "--worktree",
            "feature-1",
            "--action",
            "merge",
            "--json",
            "--token",
            "tok",
          ],
          { env: stub.env, },
        );

        expect(badAction.exitCode,).toBe(2,);
        expect(badAction.stderr,).toContain("--action must be one of finalize, commit, check, spawn",);
        expect(stub.calls,).toHaveLength(callsBeforeInvalid,);

        const topHelp = await runAsync(["--help",], { env: stub.env, },);
        expect(topHelp.stdout,).toContain("harness worktrees preflight",);
        const harnessHelp = await runAsync(["harness", "worktrees", "--help",], { env: stub.env, },);
        expect(harnessHelp.exitCode,).toBe(0,);
        expect(harnessHelp.stdout,).toContain("worktrees",);
      } finally {
        stub.stop();
      }
    },
  );
});

test(
  "harness scratch claim/list/release/prune stays local and requires --yes",
  { timeout: 30_000, },
  async () => {
    const dir = scratchDir("lolo-scratch-",);
    const repo = join(dir, "repo",);
    mkdirSync(join(repo, ".tmp", "gate-tmp",), { recursive: true, },);
    writeFileSync(join(repo, ".tmp", "gate-tmp", "tmp.txt",), "old",);
    const old = toDate("2020-01-01T00:00:00.000Z",);
    utimesSync(join(repo, ".tmp", "gate-tmp", "tmp.txt",), old, old,);
    utimesSync(join(repo, ".tmp", "gate-tmp",), old, old,);
    utimesSync(join(repo, ".tmp",), old, old,);
    const env = {
      ...process.env,
      LOOP_LORE_STATE_DIR: join(dir, "state",),
      LOOP_LORE_API_BASE_URL: "http://127.0.0.1:1",
    };

    try {
      const claim = await runAsync(
        [
          "harness",
          "scratch",
          "claim",
          "--repo-root",
          repo,
          "--purpose",
          "cli-test",
          "--run-id",
          "cli-run",
          "--json",
        ],
        { env, },
      );

      expect(claim.exitCode,).toBe(0,);
      const claimed = safeJsonParse<
        { data?: { runId?: string; manifest?: { purpose?: string; status?: string } } }
      >(claim.stdout,);

      expect(claimed.ok && claimed.value.data?.runId,).toBe("cli-run",);
      expect(claimed.ok && claimed.value.data?.manifest?.purpose,).toBe("cli-test",);

      const list = await runAsync(
        ["harness", "scratch", "list", "--repo-root", repo, "--json",],
        { env, },
      );

      expect(list.exitCode,).toBe(0,);
      expect(list.stdout,).toContain('"runId":"cli-run"',);

      const dry = await runAsync(
        ["harness", "scratch", "prune", "--repo-root", repo, "--json",],
        { env, },
      );

      expect(dry.exitCode,).toBe(0,);
      const dryParsed = safeJsonParse<
        { data?: { dryRun?: boolean; deleted?: string[]; summary?: { safe?: { count?: number } } } }
      >(dry.stdout,);

      expect(dryParsed.ok && dryParsed.value.data?.dryRun,).toBe(true,);
      expect(dryParsed.ok && dryParsed.value.data?.deleted,).toEqual([],);
      expect(dryParsed.ok && dryParsed.value.data?.summary?.safe?.count,).toBe(1,);
      expect(existsSync(join(repo, ".tmp", "gate-tmp",),),).toBe(true,);

      const applied = await runAsync(
        ["harness", "scratch", "prune", "--repo-root", repo, "--yes", "--json",],
        { env, },
      );

      expect(applied.exitCode,).toBe(0,);
      const appliedParsed = safeJsonParse<
        { data?: { dryRun?: boolean; deleted?: string[] } }
      >(applied.stdout,);

      expect(appliedParsed.ok && appliedParsed.value.data?.dryRun,).toBe(false,);
      expect(appliedParsed.ok && appliedParsed.value.data?.deleted,).toEqual(["gate-tmp",],);
      expect(existsSync(join(repo, ".tmp", "gate-tmp",),),).toBe(false,);

      const release = await runAsync(
        ["harness", "scratch", "release", "cli-run", "--repo-root", repo, "--json",],
        { env, },
      );

      expect(release.exitCode,).toBe(0,);
      expect(release.stdout,).toContain('"status":"released"',);

      const text = await runAsync(
        ["harness", "scratch", "list", "--repo-root", repo,],
        { env, },
      );

      expect(text.exitCode,).toBe(0,);
      expect(text.stdout,).toContain("released",);
      expect(text.stdout,).not.toContain("Show the full key map",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  },
);
