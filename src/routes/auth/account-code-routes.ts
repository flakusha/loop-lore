// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Public account-code routes: verification + password reset over any channel.
 * Split from index.ts to keep the size gate green; the email default path is
 * behavior-identical to before.
 */
import { Elysia, t, } from "elysia";
import type { TranslatorFn, } from "../../i18n/types";
import { ErrorResponse, } from "../../validation/schemas";
import { handleAccountCodeRequest, handlePasswordReset, handleVerifyEmail, } from "./account-email";
import { AccountChannel, AccountTokenPurpose, } from "./account-tokens";
import { accountMailLimiter, accountTokenLimiter, getClientIp, } from "./shared";
import type { HandleOpts, } from "./types";

/** Request body for the public account-code endpoints. */
const AccountEmailBody = t.Object({
  email: t.String({ minLength: 3, maxLength: 320, },),
  channel: t.Optional(t.Enum(AccountChannel,),),
  destination: t.Optional(t.String({ minLength: 1, maxLength: 320, },),),
},);

/** Request body for consuming an account verification code. */
const AccountTokenBody = t.Object({ token: t.String({ minLength: 64, maxLength: 64, },), },);
/** Request body for a self-service password reset. */
const PasswordResetBody = t.Object({
  token: t.String({ minLength: 64, maxLength: 64, },),
  password: t.String({ minLength: 6, maxLength: 200, },),
},);

/** Pull the optional i18n translator supplied by the host app derive hook. */
export function translatorFrom(context: object,): TranslatorFn | undefined {
  return "t" in context && typeof context.t === "function"
    ? context.t as TranslatorFn
    : undefined;
}

/** Mount the four unauthenticated account-code endpoints. */
export function accountCodeRoutes({ database, config, bridge, limiters, }: HandleOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "auth-account-code", },)
    .post(
      `${prefix}/auth/email/verify/request`,
      async ({ request, body, server, ...rest },) =>
        handleAccountCodeRequest({
          request,
          database,
          bridge,
          email: body.email,
          channel: body.channel,
          destination: body.destination,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountMailLimiter ?? accountMailLimiter,
          purpose: AccountTokenPurpose.VerifyEmail,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountEmailBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Request account verification code",
          description:
            "Deliver a verification code over the requested channel if the address belongs to an account; always answers 200.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/email/verify`,
      async ({ request, body, server, ...rest },) =>
        handleVerifyEmail({
          request,
          database,
          token: body.token,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountTokenLimiter ?? accountTokenLimiter,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountTokenBody,
        response: { 200: t.Object({ ok: t.Boolean(), },), 400: ErrorResponse, 422: ErrorResponse, 429: ErrorResponse, },
        detail: {
          summary: "Verify account email",
          description: "Consume a verification code and mark the account email verified.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/password/forgot`,
      async ({ request, body, server, ...rest },) =>
        handleAccountCodeRequest({
          request,
          database,
          bridge,
          email: body.email,
          channel: body.channel,
          destination: body.destination,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountMailLimiter ?? accountMailLimiter,
          purpose: AccountTokenPurpose.ResetPassword,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountEmailBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Request password reset",
          description:
            "Deliver a reset code over the requested channel if the address belongs to an account; always answers 200.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/password/reset`,
      async ({ request, body, server, ...rest },) =>
        handlePasswordReset({
          request,
          database,
          token: body.token,
          password: body.password,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountTokenLimiter ?? accountTokenLimiter,
          t: translatorFrom(rest,),
        },),
      {
        body: PasswordResetBody,
        response: { 200: t.Object({ ok: t.Boolean(), },), 400: ErrorResponse, 422: ErrorResponse, 429: ErrorResponse, },
        detail: {
          summary: "Reset password",
          description: "Consume a reset code, replace the password and revoke existing sessions.",
          tags: ["Auth",],
        },
      },
    );
}
