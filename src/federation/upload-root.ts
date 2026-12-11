// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/upload-root.ts — anchor the configured asset root onto the
// runtime instance dir.
//
// `config.assets.uploadDir` ships anchored at DATA_DIR, which freezes at
// import time — before the effective server bind is known — so its slug is
// "default" while the runtime instance dir is "port-<port>". Consumers that
// touch the filesystem directly (quota reachability, reconcile walk) must
// probe the same root the asset service writes to, which `resolveUploadDir`
// already anchors on the runtime instance dir. This helper mirrors that
// re-anchor — and the TLS cert one — for the remaining raw readers.

import { resolve as resolvePath, } from "node:path";
import { resolveInstancePath, } from "../config/instance-path";
import { resolveInstanceDir, } from "../config/state-dir";

/**
 * Anchor a configured upload dir onto the runtime instance dir.
 * A relative path, a `${DATA_DIR}` placeholder path, or a path under the
 * import-frozen DATA_DIR (the shipped default) resolves inside the runtime
 * instance dir; every other absolute path wins verbatim.
 * @param uploadDir - configured asset root (`config.assets.uploadDir`)
 * @returns the absolute path the asset service would use
 */
export function resolveUploadRoot(uploadDir: string,): string {
  const instanceDir = resolveInstanceDir(process.env,);
  return resolvePath(resolveInstancePath(uploadDir, { instanceDir, },),);
}
