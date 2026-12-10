// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The encryption test-utils contract: new chats default to the `standard`
 * tier, the throwaway key loads a usable SMK, and the key-less config
 * restores the fail-closed state (a standard-tier write is refused).
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { assertTierKeyAvailable, } from "../crypto/at-rest";
import { getSmk, initSmk, SmkMissingError, } from "../crypto/smk";
import { DEFAULT_ENCRYPTION_LEVEL, EncryptionLevel, } from "../db/enums";
import { clearSmk, loadTestSmk, NO_SMK_CONFIG, TEST_SMK_CONFIG, } from "./encryption";

afterAll(async () => {
  await clearSmk();
},);

describe("encryption test utils", () => {
  test("DEFAULT_ENCRYPTION_LEVEL is the standard tier", () => {
    expect(DEFAULT_ENCRYPTION_LEVEL,).toBe(EncryptionLevel.Standard,);
    expect(DEFAULT_ENCRYPTION_LEVEL,).toBe("standard",);
  });

  test("TEST_SMK_CONFIG loads a usable SMK for the default tier", async () => {
    expect(TEST_SMK_CONFIG.serverEncryptionKey,).toMatch(/^[0-9a-f]{64}$/,);

    await loadTestSmk();

    expect(getSmk(),).not.toBeNull();
    assertTierKeyAvailable(DEFAULT_ENCRYPTION_LEVEL,);
  });

  test("NO_SMK_CONFIG restores the fail-closed key-less state", async () => {
    await initSmk(NO_SMK_CONFIG,);

    expect(getSmk(),).toBeNull();
    expect(() => assertTierKeyAvailable(DEFAULT_ENCRYPTION_LEVEL,)).toThrow(SmkMissingError,);
    // A caller that explicitly opts out of encryption is unaffected.
    assertTierKeyAvailable(EncryptionLevel.None,);
  });
});
