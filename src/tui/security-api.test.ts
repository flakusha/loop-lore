// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every security-api helper (stubbed fetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  createKey,
  listKeys,
  loadEncryptionStatus,
  revokeKey,
  rotateKey,
  setFetch,
} from "./security-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub a successful response while recording the exact request. */
function stub(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("security-api", () => {
  it("loads encryption status", async () => {
    const data = { encryptionEnabled: true, anonymousMode: false, };
    stub(data,);
    expect(await loadEncryptionStatus({ sessionToken: "tok", },),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/encryption/status",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("lists keys", async () => {
    const data = {
      keys: [{
        id: "k1",
        actorId: "u1",
        name: "main",
        keyType: "aes",
        status: "active",
        createdAt: "2026-01-01",
        expiresAt: null,
      },],
    };

    stub(data,);
    expect(await listKeys(),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/keys",);
    expect(calls[0]!.options.method,).toBe("GET",);
  });

  it("creates a key by name (route returns id/name/status, no secret)", async () => {
    stub({ id: "k2", name: "backup", status: "active", },);
    const result = await createKey({ name: "backup", sessionToken: "tok", },);
    expect(result.ok && result.data.id,).toBe("k2",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toEqual({ name: "backup", },);
  });

  it("rotates the primary key", async () => {
    stub({ id: "k3", status: "active", message: "Primary key rotated. Old key marked as expired.", },);
    const result = await rotateKey({ sessionToken: "tok", },);
    expect(result.ok && result.data.id,).toBe("k3",);
    expect(calls[0]!.url,).toContain("/api/v1/keys/rotate",);
    expect(calls[0]!.options.method,).toBe("POST",);
  });

  it("revokes a key by encoded id", async () => {
    stub({ id: "k/1", status: "revoked", message: "Key revoked.", },);
    const result = await revokeKey({ id: "k/1", sessionToken: "tok", },);
    expect(result.ok && result.data.status,).toBe("revoked",);
    expect(calls[0]!.url,).toContain("/api/v1/keys/k%2F1",);
    expect(calls[0]!.options.method,).toBe("DELETE",);
  });

  it("maps failures to HTTP status without leaking the body", async () => {
    setFetch(
      <T,>() =>
        Promise.resolve({
          ok: false,
          error: new Error("body: secret",),
          status: 500,
          headers: new Headers(),
        },) as Promise<FetchResult<T>>,
    );

    expect(await listKeys(),).toEqual({ ok: false, error: "HTTP 500", status: 500, },);
  });
});
