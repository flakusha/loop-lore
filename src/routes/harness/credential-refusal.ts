// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Raw-body credential refusal for the harness admin forms.
 *
 * Elysia's body validation mirrors (and strips) unknown fields before the
 * handler, so a token field would silently vanish instead of being refused.
 * These hooks run on the raw JSON in `onRequest`, before the body is parsed.
 * No rejected key or value is echoed: the reply names the file-only policy.
 */
import {
  assertNoCredentialMaterial,
  CredentialInDbSettingsError,
} from "../../integrations/harness/admin-settings-validation";
import { safeJsonParse, } from "../../utils";
import { ErrorCode, HttpStatus, jsonError, } from "../http-utils";

/**
 * Read the request body as JSON without consuming the original stream (the
 * route parser still reads it afterwards).
 * @param request - the incoming request
 * @returns the parsed body, or undefined when it is empty or not JSON.
 */
export async function rawJsonBody(request: Request,): Promise<unknown> {
  if (!request.headers.get("content-type",)?.includes("application/json",)) { return undefined; }
  const raw = await request.clone().text();
  if (raw === "") { return undefined; }
  // Malformed JSON is the parser's error to report, not a credential one.
  const parsed = safeJsonParse<unknown>(raw,);
  return parsed.ok ? parsed.value : undefined;
}

/**
 * Refuse a raw body carrying credential-shaped fields.
 * @param value - the parsed raw body (free-text fields already exempted)
 * @returns the 400 envelope, or null when the body is clean.
 * @throws {unknown} any non-credential guard error is re-thrown, never swallowed.
 */
export function credentialRefusal(value: unknown,): Response | null {
  try {
    assertNoCredentialMaterial(value,);
    return null;
  } catch (error) {
    if (!(error instanceof CredentialInDbSettingsError)) { throw error; }
    return jsonError({
      message: "harness admin forms reject credential-bearing fields; ACP profile credentials are file-only",
      status: HttpStatus.BadRequest,
      code: ErrorCode.BadRequest,
    },);
  }
}
