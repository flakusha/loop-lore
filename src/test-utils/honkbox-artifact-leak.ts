// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Test-only probe for staged honkbox artifact bytes in the shared bucket. */
import fs from "node:fs";
import { join, } from "node:path";

/** Look for one test's staged bytes without trusting the shared bucket's
 * directory listing: parallel tests add and remove their own dirs at any time.
 * @param root - honkbox temp bucket
 * @param marker - bytes unique to this test's download
 * @returns true when a staged file still carries the marker
 */
export function stagedArtifactContains(root: string, marker: string,): boolean {
  for (const entry of fs.readdirSync(root,)) {
    if (!entry.startsWith("honkbox-artifact-",)) { continue; }
    try {
      const dir = join(root, entry,);
      for (const file of fs.readdirSync(dir,)) {
        const path = join(dir, file,);
        if (fs.existsSync(path,) && fs.readFileSync(path,).includes(marker,)) { return true; }
      }
    } catch {
      // A parallel test removed its own staged dir mid-scan.
    }
  }

  return false;
}
