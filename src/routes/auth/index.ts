// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Auth Routes
 *
 *   POST /api/auth/login      — authenticate, create session, return JWT
 *   POST /api/demo-login      — solo/demo mode login (no password)
 *   POST /api/auth/claim-solo — local-only solo account claim (no session minted)
 *   POST /api/auth/register   — create account + auto-login
 *   POST /api/auth/logout     — revoke session, clear cookie
 *   GET  /api/auth/me         — current user profile
 *
 * Login form submits form-encoded. On success: HX-Redirect + Set-Cookie.
 * On failure: error HTML for htmx error swap.
 */

import { Elysia, } from "elysia";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { requestAuth, } from "../http-utils/handler-context";
import { accountCodeRoutes, } from "./account-code-routes";
import { handleClaimSolo, } from "./claim-solo";
import { handleDemoLogin, handleLogin, } from "./login";
import { handleRegister, } from "./register";
import type { HandleOpts, } from "./types";

export { createClaimSoloLimiter, resetClaimSoloRateLimiter, } from "./claim-solo";
export { authProtectedRoutes, type EnrollableKind, } from "./protected-routes";
export {
  createAccountMailLimiter,
  createAccountTokenLimiter,
  createDemoLoginLimiter,
  createEnrollLimiter,
  createLoginLimiter,
  createRegisterLimiter,
  createVerifyLimiter,
  resetDemoLoginRateLimiter,
  resetEnrollRateLimiter,
  resetLoginRateLimiter,
  resetRegisterRateLimiter,
  resetVerifyRateLimiter,
} from "./shared";

/**
 * Public auth routes: login, demo-login, register plus the account-code
 * endpoints mounted from account-code-routes.
 */
export function authPublicRoutes({ database, config, bridge, limiters, }: HandleOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "auth-public", },)
    .post(
      `${prefix}/auth/login`,
      async ({ request, server, ...rest },) =>
        handleLogin(
          request,
          database,
          config,
          requestAuth(rest,).t,
          server?.requestIP(request,)?.address ?? null,
          limiters?.loginLimiter,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Login",
          description: "Authenticate with username/password, create session, return JWT in cookie.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/demo-login`,
      async ({ request, server, ...rest },) =>
        handleDemoLogin(
          request,
          database,
          config,
          requestAuth(rest,).t,
          server?.requestIP(request,)?.address ?? null,
          limiters?.demoLoginLimiter,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
          403: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Demo login",
          description: "Solo/demo mode login — no password required. Creates or reuses the demo user.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/claim-solo`,
      async ({ request, server, ...rest },) =>
        handleClaimSolo(
          request,
          database,
          config,
          requestAuth(rest,).t,
          server?.requestIP(request,)?.address ?? null,
          limiters?.claimSoloLimiter,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          403: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Claim solo account",
          description:
            "Local-only (loopback) one-time bootstrap: convert the active solo/demo user into a normal credentialed account in place. No session is minted.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/register`,
      async ({ request, server, ...rest },) =>
        handleRegister(
          request,
          database,
          config,
          requestAuth(rest,).t,
          server?.requestIP(request,)?.address ?? null,
          limiters?.registerLimiter,
          bridge,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          403: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Register",
          description: "Create a new account and automatically log in. Rate-limited to 3 attempts per hour.",
          tags: ["Auth",],
        },
      },
    )
    .use(accountCodeRoutes({ database, config, bridge, limiters, }, prefix,),);
}
