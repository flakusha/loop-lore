// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the raw-body credential refusal hooks: JSON body tolerance,
 * credential key/value refusal, and the file-only policy reply.
 */
import { describe, expect, test, } from "bun:test";
import { credentialRefusal, rawJsonBody, } from "./credential-refusal";

const POLICY_MESSAGE = "harness admin forms reject credential-bearing fields; ACP profile credentials are file-only";

function jsonRequest(body: string, contentType = "application/json; charset=utf-8",): Request {
  return new Request("http://localhost/harness", {
    method: "POST",
    headers: { "content-type": contentType, },
    body,
  },);
}

async function expectRefusal(value: unknown,): Promise<string> {
  const res = credentialRefusal(value,);
  if (res === null) { throw new Error("expected credential refusal",); }
  expect(res.status,).toBe(400,);
  const text = await res.text();
  const body = JSON.parse(text,) as { error?: string; code?: string };
  expect(body,).toMatchObject({ error: POLICY_MESSAGE, code: "BAD_REQUEST", },);
  return text;
}

describe("rawJsonBody", () => {
  test("parses a JSON body without consuming the original request", async () => {
    const raw = JSON.stringify({ turns: [{ profile: "omp", },], },);
    const request = jsonRequest(raw,);
    expect(await rawJsonBody(request,),).toEqual({ turns: [{ profile: "omp", },], },);
    expect(await request.text(),).toBe(raw,);
  });

  test("returns undefined without an application/json content type", async () => {
    expect(await rawJsonBody(jsonRequest('{"a":1}', "text/plain",),),).toBeUndefined();
  });

  test("returns undefined for an empty body", async () => {
    expect(await rawJsonBody(jsonRequest("",),),).toBeUndefined();
  });

  test("returns undefined for malformed JSON", async () => {
    expect(await rawJsonBody(jsonRequest("{not-json",),),).toBeUndefined();
  });
});

describe("credentialRefusal", () => {
  test("returns null for a clean body", () => {
    expect(credentialRefusal({ turns: [{ profile: "omp", prompt: "hello", timeoutMs: 1000, },], },),).toBeNull();
    expect(credentialRefusal(undefined,),).toBeNull();
  });

  test("refuses every credential-shaped key", async () => {
    const keys = [
      "credential",
      "secret",
      "password",
      "passwd",
      "token",
      "api_key",
      "api-key",
      "apikey",
      "authorization",
      "bearer",
      "auth",
      "command",
      "argv",
      "args",
      "env",
    ];

    for (const key of keys) {
      await expectRefusal({ [key]: "plain-value", },);
    }
  });

  test("refuses credential-shaped keys nested in objects and arrays", async () => {
    await expectRefusal({ turns: [{ nested: { token: "plain-value", }, },], },);
  });

  test("refuses every credential-shaped value without echoing it", async () => {
    const values = [
      "Bearer abcdef",
      "prefix Bearer abcdef",
      "sk-abcdefgh",
      "ghp_abcdefghijklmnopqrst",
      "github_pat_abcdef",
      "xoxb-123456",
      "-----BEGIN RSA PRIVATE KEY-----",
    ];

    for (const value of values) {
      const text = await expectRefusal({ note: value, },);
      expect(text,).not.toContain(value,);
    }
  });
});
