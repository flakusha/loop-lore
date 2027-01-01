#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * scripts/setup-lolo.ts — `bun run setup:lolo`: make `lolo` invocable as a
 * bare command by linking this checkout's bin/lolo.ts into the user bin dir.
 * Idempotent; never replaces a foreign file or link.
 */
import { lstatSync, mkdirSync, readlinkSync, symlinkSync, } from "node:fs";
import { homedir, } from "node:os";
import { dirname, join, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";

export interface LoloLinkResult {
  action: "created" | "unchanged" | "manual";
  linkPath: string;
  target: string;
  message: string;
}

export interface LoloLinkOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  target?: string;
}

/**
 * Resolve the per-platform directory that holds the user's `lolo` link.
 * @param platform - OS platform; win32 uses USERPROFILE
 * @param env - environment carrying USERPROFILE on Windows
 * @param homeDir - home directory on POSIX
 * @returns the per-platform bin directory
 */
export function resolveLoloBinDir(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  homeDir: string = homedir(),
): string {
  return platform === "win32"
    ? join(env.USERPROFILE ?? homeDir, ".local", "bin",)
    : join(homeDir, ".local", "bin",);
}

/**
 * The exact PowerShell command for a Windows operator to run.
 * @param linkPath - destination link path
 * @param target - absolute path of bin/lolo.ts
 * @returns a pasteable command
 */
export function windowsManualCommand(linkPath: string, target: string,): string {
  return `New-Item -ItemType Directory -Force '${dirname(linkPath,)}'; ` +
    `New-Item -ItemType SymbolicLink -Force -Path '${linkPath}' -Target '${target}'`;
}

/**
 * Link lolo into the user bin dir, or report the exact manual command.
 * Filesystem failures are reported, not thrown: setup must never break an
 * otherwise usable checkout.
 * @param options - injectable home, platform, env and link target
 * @returns the action taken plus an operator-facing message
 */
export function installLoloLink(options: LoloLinkOptions = {},): LoloLinkResult {
  const platform = options.platform ?? process.platform;
  const binDir = resolveLoloBinDir(platform, options.env ?? process.env, options.homeDir ?? homedir(),);
  const linkPath = join(binDir, "lolo",);
  const target = resolve(options.target ?? fileURLToPath(new URL("../bin/lolo.ts", import.meta.url,),),);

  if (platform === "win32") {
    return {
      action: "manual",
      linkPath,
      target,
      message: `Windows link directory: ${binDir}\nRun in PowerShell: ${windowsManualCommand(linkPath, target,)}`,
    };
  }

  try {
    mkdirSync(binDir, { recursive: true, mode: 0o700, },);
    let existing: ReturnType<typeof lstatSync> | undefined;
    try {
      existing = lstatSync(linkPath,);
    } catch {
      // ENOENT means the path is free; other failures surface via symlinkSync.
    }

    if (existing) {
      if (existing.isSymbolicLink() && readlinkSync(linkPath,) === target) {
        return { action: "unchanged", linkPath, target, message: `lolo link already correct: ${linkPath}`, };
      }
      return {
        action: "manual",
        linkPath,
        target,
        message: `${linkPath} is occupied; run: ln -sfn '${target}' '${linkPath}'`,
      };
    }

    symlinkSync(target, linkPath,);
    return { action: "created", linkPath, target, message: `Linked lolo: ${linkPath} -> ${target}`, };
  } catch (error) {
    return {
      action: "manual",
      linkPath,
      target,
      message: `Could not link lolo (${(error as Error).message}); ` +
        `run: mkdir -p '${binDir}' && ln -sfn '${target}' '${linkPath}'`,
    };
  }
}

if (import.meta.main) {
  process.stdout.write(`${installLoloLink().message}\n`,);
}
