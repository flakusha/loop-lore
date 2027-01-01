// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { MessageBridge, } from "../../integrations/bridge";
import type { RateLimiter, } from "../../middleware/rate-limit";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";

/**
 * Optional per-route limiter overrides. Production callers omit them (module
 * singletons in shared.ts apply); tests inject isolated instances so parallel
 * files never share mutable limiter state.
 */
export interface LimiterOverrides {
  loginLimiter?: RateLimiter;
  registerLimiter?: RateLimiter;
  demoLoginLimiter?: RateLimiter;
  claimSoloLimiter?: RateLimiter;
  verifyLimiter?: RateLimiter;
  enrollLimiter?: RateLimiter;
  accountMailLimiter?: RateLimiter;
  accountTokenLimiter?: RateLimiter;
  passwordChangeLimiter?: RateLimiter;
  emailChangeLimiter?: RateLimiter;
}

/** */
export interface HandleOpts extends ConfigHandlerOpts {
  /** Delivery bridge for code-sending routes; undefined means unconfigured (503). */
  bridge?: MessageBridge;
  /** Optional limiter overrides (tests); defaults to shared module singletons. */
  limiters?: LimiterOverrides;
}
