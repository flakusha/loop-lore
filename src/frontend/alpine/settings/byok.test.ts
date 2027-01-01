// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Isolated tests for the per-provider BYOK store in settings. */
import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { t, } from "../i18n";
import { byok, } from "./byok";
import type { ByokKeyRow, } from "./types";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;

interface Host {
  byokKeys: ByokKeyRow[];
  byokProviderChoices: string[];
  byokProvider: string;
  byokSecret: string;
  byokNotice: string;
  byokError: string;
  byokLoading: boolean;
  byokSaving: boolean;
  byokPendingDelete: string | null;
  loadByokKeys(): Promise<void>;
  loadByokProviderChoices(): Promise<void>;
  saveByokKey(): Promise<void>;
  requestByokDelete(provider: string,): void;
  cancelByokDelete(): void;
  deleteByokKey(): Promise<void>;
}

const globals = globalThis as unknown as Record<string, unknown>;
const originalApiFetch = globals.apiFetch;
const KEYS_URL = "/api/v1/user-api-keys";

/** Shape feFetch throws on a non-2xx response. */
function httpError(status: number, body?: unknown,): Error {
  return Object.assign(new Error(`HTTP ${status}`,), { status, body, },);
}

let handler: ApiFetchMock = async () => Response.json({},);
let calls: { url: string; opts?: RequestInit }[] = [];

function freshHost(): Host {
  return Object.assign({}, byok(),) as unknown as Host;
}

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globals.apiFetch = (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  globals.apiFetch = originalApiFetch;
},);

describe("settings BYOK store", () => {
  test("lists stored providers and provider choices without any secret", async () => {
    handler = async (url: string,) =>
      url === KEYS_URL
        ? Response.json([{ provider_name: "openai", created_at: "a", updated_at: "b", },],)
        : Response.json({ providers: ["openai", "anthropic", "openai",], },);

    const host = freshHost();

    await host.loadByokKeys();
    await host.loadByokProviderChoices();

    expect(calls.map((call,) => call.url),).toEqual([KEYS_URL, `${KEYS_URL}/providers`,],);
    expect(host.byokKeys,).toEqual([{ provider_name: "openai", created_at: "a", updated_at: "b", },],);
    expect(host.byokProviderChoices,).toEqual(["anthropic", "openai",],);
    expect("api_key" in host.byokKeys[0]!,).toBe(false,);
  });

  test("falls back to free text when the provider endpoint is unavailable", async () => {
    handler = async (url: string,) => {
      if (url === KEYS_URL) { return Response.json([],); }
      throw httpError(403, {},);
    };

    const host = freshHost();

    await host.loadByokKeys();
    await host.loadByokProviderChoices();

    expect(host.byokProviderChoices,).toEqual([],);
    expect(host.byokNotice,).toBe(t("common.providerListAdminOnly",),);
    expect(host.byokError,).toBe("",);
  });

  test("rejects empty provider or secret without a request", async () => {
    const host = freshHost();
    host.byokProvider = "openai";
    host.byokSecret = "";

    await host.saveByokKey();

    expect(calls,).toEqual([],);
    expect(host.byokError,).toBe(t("common.required",),);
  });

  test("saves the chosen provider and clears the secret", async () => {
    handler = async (url: string,) =>
      url === KEYS_URL && calls.at(-1,)?.opts?.method === "POST"
        ? Response.json({ ok: true, provider: "openai", },)
        : Response.json([{ provider_name: "openai", created_at: "a", updated_at: "b", },],);

    const host = freshHost();
    host.byokProvider = " openai ";
    host.byokSecret = "sk-test-secret";

    await host.saveByokKey();

    const post = calls.find((call,) => call.opts?.method === "POST")!;
    expect(post.url,).toBe(KEYS_URL,);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({
      name: "openai",
      provider: "openai",
      api_key: "sk-test-secret",
    },);

    expect(host.byokSecret,).toBe("",);
    expect(host.byokError,).toBe("",);
    expect(host.byokKeys,).toHaveLength(1,);
  });

  test("surfaces the server's rejection and never echoes the secret", async () => {
    handler = async () => {
      throw Object.assign(httpError(400, { error: "Unknown provider: nope", },), {
        message: "Unknown provider: nope",
      },);
    };

    const host = freshHost();
    host.byokProvider = "nope";
    host.byokSecret = "sk-test-secret";

    await host.saveByokKey();

    expect(host.byokError,).toContain("Unknown provider: nope",);
    expect(host.byokError,).toContain("(400)",);
    expect(host.byokSecret,).toBe("",);
    expect(JSON.stringify(host,),).not.toContain("sk-test-secret",);
  });

  test("deletes only after an explicit confirmation", async () => {
    const rows = [{ provider_name: "my provider/x", created_at: "a", updated_at: "b", },];
    handler = async (url: string,) =>
      url.startsWith(KEYS_URL,) && calls.at(-1,)?.opts?.method === "DELETE"
        ? new Response(null, { status: 204, },)
        : Response.json(rows,);

    const host = freshHost();
    await host.loadByokKeys();

    await host.deleteByokKey();
    expect(calls.filter((call,) => call.opts?.method === "DELETE"),).toEqual([],);

    host.requestByokDelete("my provider/x",);
    host.cancelByokDelete();
    await host.deleteByokKey();
    expect(calls.filter((call,) => call.opts?.method === "DELETE"),).toEqual([],);

    host.requestByokDelete("my provider/x",);
    await host.deleteByokKey();

    const del = calls.find((call,) => call.opts?.method === "DELETE")!;
    expect(del.url,).toBe(`${KEYS_URL}/my%20provider%2Fx`,);
    expect(host.byokPendingDelete,).toBeNull();
    expect(host.byokKeys,).toEqual(rows,);
  });

  test("reports a network failure without keeping the secret", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();
    host.byokProvider = "openai";
    host.byokSecret = "sk-test-secret";

    await host.saveByokKey();

    expect(host.byokError,).toBe(t("toasts.networkError",),);
    expect(host.byokSecret,).toBe("",);
  });
});
