// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP factor route mounting (Tier 1 item 1.8); handlers live in totp.ts.
 */
import { Elysia, t, } from "elysia";
import {
  ErrorResponse,
  TotpConfirmBody,
  TotpEnrollBody,
  TotpVerifyBody,
} from "../../validation/schemas";
import { enrollLimiter, verifyLimiter, } from "./shared";
import {
  handleTotpConfirmFactor,
  handleTotpEnrollFactor,
  handleTotpVerifyFactor,
} from "./totp";
import type { TotpVerifyPurpose, } from "./totp";
import type { HandleOpts, } from "./types";

/**
 * Read the derived identity fields Elysia merged into the handler context.
 * @param rest Handler context remainder.
 * @returns The string identity fields, or nulls when absent.
 */
function identityFrom(
  rest: Record<string, unknown>,
): { userId: string | null; sessionId: string | null; userRole: string | null } {
  const pick = (key: string,): string | null => (key in rest && typeof rest[key] === "string" ? rest[key] : null);
  return { userId: pick("userId",), sessionId: pick("sessionId",), userRole: pick("userRole",), };
}

/**
 * Mount the TOTP factor endpoints on `prefix`.
 */
export function totpRoute(
  { database, config, limiters, }: Pick<HandleOpts, "database" | "config" | "limiters">,
  prefix = "/api",
): Elysia {
  const enroll = limiters?.enrollLimiter ?? enrollLimiter;
  const verify = limiters?.verifyLimiter ?? verifyLimiter;
  return new Elysia({ name: "auth-totp", },)
    .post(
      `${prefix}/auth/factors/totp/enroll`,
      async ({ ...rest },) => handleTotpEnrollFactor({ database, config, ...identityFrom(rest,), limiter: enroll, },),
      {
        body: TotpEnrollBody,
        response: {
          200: t.Object({ factorId: t.String(), secret: t.String(), otpauthUri: t.String(), },),
          401: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Enroll TOTP factor",
          description: "Mint an unconfirmed TOTP factor; the secret and otpauth URI are returned once.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/factors/totp/confirm`,
      async ({ body, ...rest },) => {
        const { factorId, code, } = body as { factorId: string; code: string };
        return handleTotpConfirmFactor({ database, config, ...identityFrom(rest,), factorId, code, limiter: verify, },);
      },
      {
        body: TotpConfirmBody,
        response: {
          200: t.Object({ verified: t.Boolean(), recoveryCodes: t.Array(t.String(),), },),
          401: ErrorResponse,
          404: ErrorResponse,
          410: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Confirm TOTP enrollment",
          description: "Activate a TOTP factor with a valid first code; recovery codes are returned once.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/factors/totp/verify`,
      async ({ body, ...rest },) => {
        const { factorId, code, purpose, } = body as { factorId: string; code: string; purpose: TotpVerifyPurpose };
        return handleTotpVerifyFactor({
          database,
          config,
          ...identityFrom(rest,),
          factorId,
          code,
          purpose,
          limiter: verify,
        },);
      },
      {
        body: TotpVerifyBody,
        response: {
          200: t.Any(),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Verify TOTP factor",
          description: "Verify a TOTP or recovery code: elevate the session (login/stepup) or disable the factor.",
          tags: ["Auth",],
        },
      },
    );
}
