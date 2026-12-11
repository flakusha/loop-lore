// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Raw ledger pane: canonical load, refusal, row formatting/escaping and no
 * write keys. Resource contract: the fetch seam is restored after every test;
 * no ports, no subprocess, no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { type LedgerRow, loadLedger, setFetch, } from "./api";
import { formatLedgerRow, HarnessLedger, } from "./harness-ledger";

const RESET = Date.parse("2026-01-01T00:00:00.000Z",);

const ROW: LedgerRow = {
  profile: "omp-main",
  dispatchesInWindow: 3,
  tokensInDay: 1234,
  quotaResetAt: RESET,
};

const NO_RESET: LedgerRow = {
  profile: "codex",
  dispatchesInWindow: 0,
  tokensInDay: 0,
  quotaResetAt: null,
};

interface Call {
  path: string;
  method: string;
}

/** Answer ledger GETs from the fixture, recording path and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);

    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every ledger read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("HarnessLedger", () => {
  it("loads the canonical endpoint and keeps the raw rows", async () => {
    const calls = route({ items: [ROW, NO_RESET,], },);
    const ledger = new HarnessLedger();

    await ledger.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/ledger", method: "GET", },);
    expect(ledger.getItems(),).toEqual([ROW, NO_RESET,],);
  });

  it("reports a refusal as no rows with an error message", async () => {
    refuse();
    const ledger = new HarnessLedger();

    await ledger.load("tok",);

    expect(ledger.hasItems(),).toBe(false,);
    expect(ledger.loadError(),).toBe("admin only",);
    expect(ledger.render(60, true,),).toEqual([],);
  });

  it("renders compact rows with reset times and the tab hint", async () => {
    route({ items: [ROW, NO_RESET,], },);
    const ledger = new HarnessLedger();

    await ledger.load("tok",);
    const rows = ledger.render(60, true,).join("\n",);

    expect(rows,).toContain("Ledger ←",);
    expect(rows,).toContain("omp-main",);
    expect(rows,).toContain("3 disp  1234 tok  reset 2026-01-01T00:00:00.000Z",);
    expect(rows,).toContain("reset never",);
    expect(rows,).toContain("[Tab] switch list",);
  });

  it("drives no writes from pane keys", async () => {
    route({ items: [ROW,], },);
    const ledger = new HarnessLedger();
    await ledger.load("tok",);
    const calls = route({ items: [ROW,], },);
    const before = ledger.getItems();

    for (const key of ["a", "d", "x", "e", "n", "\r", "\n", "j", "k",]) {
      ledger.handleInput(key,);
    }

    expect(calls,).toEqual([],);
    expect(ledger.getItems(),).toBe(before,);
  });

  it("escapes braces from the wire body in a row", () => {
    const line = formatLedgerRow({ ...ROW, profile: "{evil}", },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
  });
});

describe("loadLedger", () => {
  it("reads the ledger endpoint and passes the rows through", async () => {
    const calls = route({ items: [ROW, NO_RESET,], },);

    const result = await loadLedger("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/ledger", method: "GET", },);
    expect(result,).toEqual({ ok: true, data: { items: [ROW, NO_RESET,], }, },);
  });
});
