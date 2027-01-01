// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { restoreEnv, saveEnv, withEnv, } from "./env-snapshot";

const PROBE = "LL_TEST_ENV_SNAPSHOT_PROBE";
const prior = saveEnv([PROBE,],);

afterEach(() => {
  restoreEnv(prior,);
},);

describe("env-snapshot", () => {
  test("restoreEnv puts an unset key back to unset", () => {
    delete process.env[PROBE];
    const saved = saveEnv([PROBE,],);
    process.env[PROBE] = "set";
    restoreEnv(saved,);
    expect(process.env[PROBE],).toBeUndefined();
  });

  test("restoreEnv puts a set key back to its captured value", () => {
    process.env[PROBE] = "original";
    const saved = saveEnv([PROBE,],);
    process.env[PROBE] = "changed";
    restoreEnv(saved,);
    expect(process.env[PROBE],).toBe("original",);
  });

  test("withEnv applies overrides and restores both set and unset keys", async () => {
    process.env[PROBE] = "original";
    await withEnv({ [PROBE]: "inside", LL_TEST_ENV_SNAPSHOT_UNSET: "x", }, () => {
      expect(process.env[PROBE],).toBe("inside",);
      expect(process.env.LL_TEST_ENV_SNAPSHOT_UNSET,).toBe("x",);
    },);

    expect(process.env[PROBE],).toBe("original",);
    expect(process.env.LL_TEST_ENV_SNAPSHOT_UNSET,).toBeUndefined();
  });

  test("withEnv restores overrides when fn throws", async () => {
    process.env[PROBE] = "original";
    await withEnv({ [PROBE]: "inside", }, async () => {
      throw new Error("boom",);
    },).catch(() => {},);

    expect(process.env[PROBE],).toBe("original",);
  });
});
