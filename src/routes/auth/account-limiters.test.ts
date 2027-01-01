// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for the account-code limiter singletons and factories. Factories
 * own isolated state per file; singletons are only peeked so parallel files
 * never share mutable buckets.
 */
import { describe, expect, test, } from "bun:test";
import {
  accountMailLimiter,
  accountTokenLimiter,
  createAccountMailLimiter,
  createAccountTokenLimiter,
} from "./shared";

const NOW = 1_700_000_000_000;

describe("account-code limiters", () => {
  test("accountMailLimiter singleton and factory share the 5-per-minute budget", () => {
    expect(accountMailLimiter.peek("account-mail:coverage-probe", NOW,).allowed,).toBe(true,);

    const limiter = createAccountMailLimiter();
    try {
      const key = "account-mail:factory-probe";
      for (let i = 0; i < 5; i += 1) {
        expect(limiter.peek(key, NOW,).allowed,).toBe(true,);
        limiter.record(key, NOW,);
      }

      expect(limiter.peek(key, NOW,).allowed,).toBe(false,);
      expect(limiter.peek(key, NOW + 60_001,).allowed,).toBe(true,);
    } finally {
      limiter.destroy();
    }
  });

  test("accountTokenLimiter singleton and factory share the 10-per-minute budget", () => {
    expect(accountTokenLimiter.peek("account-token:coverage-probe", NOW,).allowed,).toBe(true,);

    const limiter = createAccountTokenLimiter();
    try {
      const key = "account-token:factory-probe";
      for (let i = 0; i < 10; i += 1) {
        expect(limiter.peek(key, NOW,).allowed,).toBe(true,);
        limiter.record(key, NOW,);
      }

      expect(limiter.peek(key, NOW,).allowed,).toBe(false,);
      expect(limiter.peek(key, NOW + 60_001,).allowed,).toBe(true,);
    } finally {
      limiter.destroy();
    }
  });
});
