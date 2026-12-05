// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, statSync, } from "node:fs";
import { join, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import {
  HARNESS_SECRET_MOUNT_ENV,
  mountAuthStoreDir,
  mountThreadSecrets,
  threadSecretMountEnv,
} from "./thread-secret-mount";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(appTmpRoot("harness",), "harness-auth-mount-",),);
},);

afterEach(() => {
  rmSync(root, { recursive: true, force: true, },);
},);

describe("thread auth store mount", () => {
  it("materializes the auth dir with 0700 permissions", async () => {
    const auth = join(root, "auth", "omp",);
    await mountAuthStoreDir(auth,);
    expect(statSync(auth,).mode & 0o777,).toBe(0o700,);
  });

  it("keeps the secret mount path-only", async () => {
    const secret = "witness-secret-value";
    const mount = await mountThreadSecrets({ root, secrets: { zai: secret, }, },);
    const file = mount.files.zai;
    if (!file) { throw new Error("the mounted key is missing",); }

    expect(statSync(mount.dir,).mode & 0o777,).toBe(0o700,);
    expect(statSync(file,).mode & 0o777,).toBe(0o600,);
    expect(threadSecretMountEnv(mount,),).toEqual({ [HARNESS_SECRET_MOUNT_ENV]: mount.dir, },);
    expect(JSON.stringify(threadSecretMountEnv(mount,),),).not.toContain(secret,);
  });
});
