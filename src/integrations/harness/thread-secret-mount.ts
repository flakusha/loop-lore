// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-secret-mount.ts — the per-thread secret mount.
 *
 * A thread's secrets are MATERIALIZED as 0600 files inside the thread dir
 * and the child receives ONLY the mount path (one env var). A secret VALUE
 * never travels in the child env, in argv, in a log line or in an audit row.
 *
 * `scrubEnv()` stays the floor: the mount env is applied ON TOP of the
 * scrubbed environment and the known secret names are stripped afterwards, so
 * a mount can never smuggle a value back into the environment.
 */

import fs from "node:fs/promises";
import { join, } from "node:path";

/** The env var carrying the mount dir to the child. */
export const HARNESS_SECRET_MOUNT_ENV = "HARNESS_SECRET_MOUNT";

/** The mount dir name inside the thread dir. */
const MOUNT_DIR = "secrets";

/**
 * Where a thread's secrets are mounted: inside its thread dir. Resolvable
 * BEFORE anything is written, so the isolation gate can judge the mount's
 * location without materializing a single secret file.
 * @param root - the thread dir
 * @returns the absolute mount dir
 */
export function threadSecretMountDir(root: string,): string {
  return join(root, MOUNT_DIR,);
}

/** One mounted secret: its name and the file it lives in. NEVER its value. */
export interface ThreadSecretMount {
  /** The mount dir (absolute) — the only thing that travels to the child. */
  readonly dir: string;
  /** Secret name → the absolute path of the file holding it. */
  readonly files: Readonly<Record<string, string>>;
}

/**
 * Materialize the thread's secrets inside the thread dir: one 0600 file per
 * secret, in a 0700 dir. The values are never logged.
 * @param input - the thread dir and the secret values
 * @returns the mount handle (paths only)
 * @throws {Error} when the mount dir or a secret file cannot be written
 */
export async function mountThreadSecrets(input: {
  root: string;
  secrets: Record<string, string>;
},): Promise<ThreadSecretMount> {
  const dir = threadSecretMountDir(input.root,);
  await fs.mkdir(dir, { recursive: true, mode: 0o700, },);
  const files: Record<string, string> = {};
  for (const [name, value,] of Object.entries(input.secrets,)) {
    // The name is a provider name, never a path: it is reduced to a safe
    // file name so a hostile name cannot escape the mount dir.
    const path = join(dir, `${name.replace(/[^A-Za-z0-9_.-]/g, "_",)}.key`,);
    await fs.writeFile(path, value, { encoding: "utf8", mode: 0o600, },);
    // writeFile applies the mode only when it CREATES the file, so the
    // permission of an existing mount file is set explicitly.
    await fs.chmod(path, 0o600,);
    files[name] = path;
  }

  return { dir, files, };
}

/**
 * The child env of a mounted thread: the mount PATH only, never a value.
 * @param mount - the mount handle
 * @returns the env additions for the child process
 */
export function threadSecretMountEnv(mount: ThreadSecretMount,): Record<string, string> {
  return { [HARNESS_SECRET_MOUNT_ENV]: mount.dir, };
}

/**
 * Materialize the auth HOME of a thread/profile with 0700 permissions.
 * Paths only: no credential is read or written here.
 * @param dir - the contained auth dir from harness-auth-scope.ts
 * @returns the absolute auth dir
 * @throws {Error} when the dir cannot be created or tightened
 */
export async function mountAuthStoreDir(dir: string,): Promise<string> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700, },);
  // mkdir mode does not tighten an already-existing dir.
  await fs.chmod(dir, 0o700,);
  return dir;
}
