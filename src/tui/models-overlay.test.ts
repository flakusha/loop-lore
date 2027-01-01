// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ModelsOverlay (pi-tui): the three-level drill-down (roles → providers →
 * models), the c/r/p action keys and the failure/403 path — driven through
 * the models-api setFetch seam. Pure component.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./models-api";
import type { ProviderSummary, ResolvedRole, } from "./models-api";
import { ModelsOverlay, } from "./models-overlay";
import { stripRows, tick, } from "./test-support";

interface Recorded {
  url: string;
  options: SafeFetchOptions;
}

const calls: Recorded[] = [];
const realFetch = safeFetch;

const ROLES: ResolvedRole[] = [
  { role: "main", provider: "openai", model: "gpt-x", source: "db", },
  { role: "aux", provider: "", model: "", source: "default", },
];

const PROVIDERS: ProviderSummary[] = [
  { name: "openai", label: "OpenAI", status: "healthy", modelCount: 2, },
  { name: "ollama", label: "Ollama", status: "unreachable", modelCount: 0, error: "conn refused", },
];

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

function route(): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (url.endsWith("/admin/model-roles",)) {
        return ok({ roles: ROLES, overrides: {}, validRoles: ["main", "aux",], } as T,);
      }

      if (url.endsWith("/rescan",)) {
        return ok({ providers: PROVIDERS, } as T,);
      }

      if (url.endsWith("/admin/providers",)) {
        return ok({ providers: PROVIDERS, } as T,);
      }

      if (url.includes("/models",)) {
        return ok({ name: "openai", label: "OpenAI", models: [{ id: "gpt-x", }, { id: "mini", },], } as T,);
      }

      if (url.endsWith("/test-connection",)) {
        return ok({ ok: true, status: "reachable", latencyMs: 12, } as T,);
      }

      return ok(true as T,);
    },
  );
}

afterEach(() => {
  calls.length = 0;
  setFetch(realFetch,);
},);

function build(): ModelsOverlay {
  return new ModelsOverlay({ sessionToken: "tok", getViewportRows: () => 24, },);
}

describe("ModelsOverlay", () => {
  it("shows roles with their source tag on open", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("main",);
    expect(rows,).toContain("gpt-x",);
    expect(rows,).toContain("[db]",);
    expect(rows,).toContain("aux",);
    expect(rows,).toContain("[default]",);
    expect(rows,).toContain("Up/Down: move | Enter: pick provider",);
    expect(overlay.isVisible(),).toBe(true,);
  });

  it("Enter drills providers, then models, then assigns and returns to roles", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("\r",); // roles -> providers
    await tick(2,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("healthy",);

    overlay.handleInput("\r",); // providers -> models
    await tick(2,);
    const modelRows = stripRows(overlay.render(70,),).join("\n",);
    expect(modelRows,).toContain("gpt-x",);
    expect(modelRows,).toContain("mini",);

    overlay.handleInput("\r",); // models -> assign
    await tick(2,);
    await tick();
    expect(calls.some((call,) => call.options.method === "PUT"),).toBe(true,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("main -> openai / gpt-x",);
  });

  it("arrows move the cursor before Enter", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("\x1b[B",);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("> aux",);
  });

  it("`c` clears the focused role's override", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("c",);
    await tick(2,);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(true,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("main override cleared",);
  });

  it("`r` rescans providers", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("r",);
    await tick(2,);
    expect(calls.some((call,) => call.url.endsWith("/rescan",)),).toBe(true,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("providers rescanned",);
  });

  it("`p` on the providers level pings the focused provider", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("\r",); // to providers
    await tick(2,);
    overlay.handleInput("p",);
    await tick(2,);
    expect(calls.some((call,) => call.url.endsWith("/test-connection",)),).toBe(true,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("reachable 12ms",);
  });

  it("`p` elsewhere explains itself", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("p",);
    await tick();
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("press p on a provider row",);
  });

  it("keeps the level's key hints after a status message", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("p",); // wrong level: status message, not a footer replacement
    await tick();
    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("press p on a provider row",);
    expect(rows,).toContain("c: clear override",);
  });

  it("keeps the level hints after a successful write", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    overlay.handleInput("c",);
    await tick(2,);
    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("main override cleared",);
    expect(rows,).toContain("c: clear override",);
    expect(rows,).toContain("Esc: close",);
  });

  it("a failed load renders the error in place of the rows", async () => {
    setFetch(
      <T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
        Promise.resolve({
          ok: false,
          error: new Error("admin only",),
          status: 403,
          headers: new Headers(),
        },),
    );

    const overlay = build();
    overlay.show();
    await tick(2,);

    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("admin only",);
  });

  it("dismiss closes an open overlay and reports it", async () => {
    route();
    const overlay = build();
    expect(overlay.dismiss(),).toBe(false,);
    overlay.show();
    await tick();
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("handles no keys while hidden", async () => {
    route();
    const overlay = build();
    overlay.handleInput("c",);
    await tick();
    expect(calls,).toEqual([],);
  });

  it("a stale roles response loses to the newer one after hide + reopen", async () => {
    const queue: Promise<FetchResult<unknown>>[] = [];
    setFetch(
      <T,>(url: string,): Promise<FetchResult<T>> => {
        if (url.endsWith("/admin/model-roles",)) {
          const next = queue.shift();
          return (next ?? ok(true,)) as Promise<FetchResult<T>>;
        }

        return ok(true as T,);
      },
    );

    const slow = Promise.withResolvers<FetchResult<unknown>>();
    const fast = Promise.withResolvers<FetchResult<unknown>>();
    queue.push(slow.promise, fast.promise,);

    const overlay = build();
    overlay.show(); // consumes the slow response
    overlay.hide();
    overlay.show(); // consumes the fast response
    slow.resolve(
      ok({
        roles: [{ role: "main", provider: "old", model: "stale", source: "db", },],
        overrides: {},
        validRoles: ["main",],
      },),
    );

    fast.resolve(
      ok({
        roles: [{ role: "aux", provider: "new", model: "fresh", source: "db", },],
        overrides: {},
        validRoles: ["aux",],
      },),
    );

    await tick(3,);

    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("fresh",);
    expect(rows,).not.toContain("stale",);
  });

  it("a slow roles refresh resolving after drilling does not clobber provider rows", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);

    const slow = Promise.withResolvers<FetchResult<unknown>>();
    setFetch(
      <T,>(url: string,): Promise<FetchResult<T>> => {
        if (url.endsWith("/admin/model-roles",)) {
          return slow.promise as Promise<FetchResult<T>>;
        }

        if (url.endsWith("/admin/providers",)) {
          return ok({ providers: PROVIDERS, } as T,);
        }

        return ok(true as T,);
      },
    );

    void overlay.refresh(); // slow roles load in flight at the roles level
    overlay.handleInput("\r",); // drill to providers before it lands
    await tick(2,);
    slow.resolve(
      ok({
        roles: [{ role: "main", provider: "stale", model: "stale", source: "db", },],
        overrides: {},
        validRoles: ["main",],
      },),
    );

    await tick(2,);

    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("healthy",);
    expect(rows,).not.toContain("stale",);
  });

  it("a commit resolving after hide does not rewrite rows or status", async () => {
    const assign = Promise.withResolvers<FetchResult<unknown>>();
    setFetch(
      <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (options?.method === "PUT") {
          return assign.promise as Promise<FetchResult<T>>;
        }

        if (url.endsWith("/admin/model-roles",)) {
          return ok({ roles: ROLES, overrides: {}, validRoles: ["main", "aux",], } as T,);
        }

        if (url.endsWith("/admin/providers",)) {
          return ok({ providers: PROVIDERS, } as T,);
        }

        if (url.includes("/models",)) {
          return ok({ name: "openai", label: "OpenAI", models: [{ id: "gpt-x", }, { id: "mini", },], } as T,);
        }

        return ok(true as T,);
      },
    );

    const overlay = build();
    overlay.show();
    await tick(2,);
    overlay.handleInput("\r",); // providers
    await tick(2,);
    overlay.handleInput("\r",); // models
    await tick(2,);
    overlay.handleInput("\r",); // assign, response still in flight
    overlay.hide();

    assign.resolve(ok(true,),);
    await tick(3,);

    const rows = stripRows(overlay.render(70,),).join("\n",);
    expect(rows,).toContain("mini",); // model rows untouched
    expect(rows,).not.toContain("main -> openai / gpt-x",);
  });

  it("a ping resolving after hide does not write the verdict", async () => {
    const ping = Promise.withResolvers<FetchResult<unknown>>();
    setFetch(
      <T,>(url: string,): Promise<FetchResult<T>> => {
        if (url.endsWith("/test-connection",)) {
          return ping.promise as Promise<FetchResult<T>>;
        }

        if (url.endsWith("/admin/model-roles",)) {
          return ok({ roles: ROLES, overrides: {}, validRoles: ["main", "aux",], } as T,);
        }

        if (url.endsWith("/admin/providers",)) {
          return ok({ providers: PROVIDERS, } as T,);
        }

        return ok(true as T,);
      },
    );

    const overlay = build();
    overlay.show();
    await tick(2,);
    overlay.handleInput("\r",); // providers
    await tick(2,);
    overlay.handleInput("p",);
    overlay.hide();

    ping.resolve(ok({ ok: true, status: "reachable", latencyMs: 12, },),);
    await tick(2,);

    expect(stripRows(overlay.render(70,),).join("\n",),).not.toContain("reachable 12ms",);
  });
});

describe("ModelsOverlay / filter", () => {
  it("claims filter keys while filtering, leaving shell toggles and Ctrl+C alone", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);
    expect(overlay.capturesInput("\x1b",),).toBe(false,);
    overlay.handleInput("/",);
    expect(overlay.isTyping(),).toBe(true,);
    for (const key of ["\x1b", "q", "c", "r", "p", "a", "/",]) {
      expect(overlay.capturesInput(key,),).toBe(true,);
    }

    expect(overlay.capturesInput("\x03",),).toBe(false,);
    expect(overlay.capturesInput("\x1bOP",),).toBe(false,);
  });

  it("treats action letters as filter text, clears on first Esc and leaves dismiss to the shell", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);
    const before = calls.length;
    overlay.handleInput("/",);
    for (const ch of "q/cpr") {
      overlay.handleInput(ch,);
    }

    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("q/cpr (0)",);
    expect(calls,).toHaveLength(before,);
    overlay.handleInput("\x1b",);
    expect(overlay.isTyping(),).toBe(false,);
    expect(overlay.isVisible(),).toBe(true,);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("targets the original source row for overlay action keys after filtering", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);
    overlay.handleInput("/",);
    for (const ch of "aux") {
      overlay.handleInput(ch,);
    }

    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("aux (1)",);
    overlay.handleInput("\x1b",);
    overlay.handleInput("c",); // clear the highlighted role (source row 1 = aux)
    await tick(2,);
    expect(
      calls.some((call,) => call.url.endsWith("/admin/model-roles/aux",) && call.options.method === "DELETE"),
    ).toBe(true,);
  });

  it("Enter drills into the next level using the source row index", async () => {
    route();
    const overlay = build();
    overlay.show();
    await tick(2,);
    overlay.handleInput("/",);
    for (const ch of "aux") {
      overlay.handleInput(ch,);
    }

    overlay.handleInput("\r",);
    await tick(2,);
    expect(stripRows(overlay.render(70,),).join("\n",),).toContain("OpenAI",);
  });
});
