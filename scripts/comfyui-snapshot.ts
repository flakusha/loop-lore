// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * scripts/comfyui-snapshot.ts — capture the pinned ComfyUI `/object_info`
 * snapshot fixture from a live instance (GET-only).
 *
 * The base URL defaults to `http://localhost:8188`, matching the
 * `resolveBackendUrls` fallback in
 * `src/generation/lora/routes/urls.ts`; override with `--base-url` (or
 * point `--base-url` at a proxied instance and pass `--api-key`, which is
 * forwarded to the client as a Bearer header and never written to disk).
 *
 * Raw `/object_info` is never persisted by this script: only the
 * `snapshotOf` projection lands in the fixture, and the sidecar records
 * host:port + server versions only (no auth material, no home paths).
 *
 * Timeouts: `--timeout-ms` bounds the `/system_stats` fetch; `getNodeInfo()`
 * keeps its hardcoded 10 s `/object_info` cap in the client
 * (`providers/comfyui.ts`) regardless of the plumbed client timeout.
 *
 * Usage: `bun run comfyui:snapshot [--base-url URL] [--api-key KEY]
 *        [--out FILE]`
 */
import { mkdir, rename, writeFile, } from "node:fs/promises";
import { dirname, join, } from "node:path";
import { integer, object, option, optional, runScript, string, withDefault, } from "../src/cli/parser";
import { snapshotOf, } from "../src/generation/comfyui-converter/object-info";
import { objectInfoSha256, } from "../src/generation/comfyui-converter/schema-authority";
import { ComfyUIClient, } from "../src/generation/providers/comfyui";

/** Repo root (scripts/ lives directly under it). */
const ROOT = join(import.meta.dir, "..",);

/** Default fixture path, relative to the repo root. */
const DEFAULT_OUT = join(
  ROOT,
  "src/generation/comfyui-converter/fixtures/object-info.json",
);

/**
 * Sidecar path for a fixture output path: a trailing `.json` becomes
 * `.meta.json` (the default `object-info.json` → `object-info.meta.json`);
 * any other suffix gets `.meta.json` appended. The result never equals
 * `out`, so the sidecar can never overwrite the fixture.
 * @param out - Fixture output path
 * @returns {string}
 */
export function metaPathFor(out: string,): string {
  return out.endsWith(".json",) ? `${out.slice(0, -".json".length,)}.meta.json` : `${out}.meta.json`;
}

/**
 * Reject a degenerate capture before anything is written. The 0 floor is
 * principled, not tuned: a real ComfyUI always registers at least one
 * class, so an empty 200 payload means a wrong or proxied instance.
 * @param classCount - Classes in the projected snapshot
 * @throws {Error} When the snapshot is empty
 */
export function assertUsableSnapshot(classCount: number,): void {
  if (classCount === 0) {
    throw new Error("comfyui:snapshot: /object_info returned zero classes — refusing to overwrite the pinned fixture",);
  }
}

/**
 * Write via a sibling temp file + rename so a crash mid-write never
 * leaves a truncated fixture behind.
 * @param path - Destination path
 * @param text - File content
 */
async function writeAtomic(path: string, text: string,): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, "utf8",);
  await rename(tmp, path,);
}

/**
 * Best-effort `GET /system_stats` extraction for the sidecar. Stats are
 * provenance, not the payload: a failure yields nulls, never a failed
 * capture. Only version fields are read — `argv` and device detail (which
 * can carry home paths) are deliberately not copied over.
 * @param baseUrl - ComfyUI base URL (trailing slashes tolerated)
 * @param apiKey - Optional Bearer credential for proxied instances
 * @param timeoutMs - Fetch deadline in ms
 * @returns The version fields the sidecar pins, or nulls when unavailable
 */
async function fetchStats(
  baseUrl: string,
  apiKey: string | undefined,
  timeoutMs: number,
): Promise<{
  comfyuiVersion: string | null;
  frontendVersion: string | null;
  templatesVersion: string | null;
  pythonVersion: string | null;
  pytorchVersion: string | null;
}> {
  const empty = {
    comfyuiVersion: null,
    frontendVersion: null,
    templatesVersion: null,
    pythonVersion: null,
    pytorchVersion: null,
  };
  const asVersion = (value: unknown,): string | null => typeof value === "string" && value.length > 0 ? value : null;
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "",)}/system_stats`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}`, } : undefined,
      signal: AbortSignal.timeout(timeoutMs,),
    },);
    if (!response.ok) { return empty; }
    const body = await response.json() as { system?: Record<string, unknown> };
    const system = body.system ?? {};
    return {
      comfyuiVersion: asVersion(system.comfyui_version,),
      frontendVersion: asVersion(
        system.installed_frontend_version ?? system.required_frontend_version,
      ),
      templatesVersion: asVersion(system.installed_templates_version,),
      pythonVersion: asVersion(system.python_version,),
      pytorchVersion: asVersion(system.pytorch_version,),
    };
  } catch {
    return empty;
  }
}

/**
 * Capture the live snapshot, write the fixture + sidecar, print the digest.
 * @returns 0 on success.
 * @throws {Error} When `/object_info` cannot be fetched.
 */
export async function main(): Promise<number> {
  const args = runScript(
    object({
      baseUrl: withDefault(option("--base-url", string(),), "http://localhost:8188",),
      apiKey: optional(option("--api-key", string(),),),
      timeoutMs: withDefault(option("--timeout-ms", integer({ min: 1, },),), 30_000,),
      out: withDefault(option("--out", string(),), DEFAULT_OUT,),
    },),
    {
      programName: "comfyui:snapshot",
      brief: "Capture the pinned ComfyUI object-info snapshot fixture (GET-only).",
      help: "option",
    },
  );

  const started = performance.now();
  const client = new ComfyUIClient({
    baseUrl: args.baseUrl,
    timeout: args.timeoutMs,
    ...(args.apiKey ? { apiKey: args.apiKey, } : {}),
  },);
  const info = await client.getNodeInfo();
  const snapshot = snapshotOf(info,);
  const digest = objectInfoSha256(snapshot,);
  const classCount = Object.keys(snapshot,).length;
  assertUsableSnapshot(classCount,);

  const text = `${JSON.stringify(snapshot,)}\n`;
  await mkdir(dirname(args.out,), { recursive: true, },);
  await writeAtomic(args.out, text,);

  const stats = await fetchStats(args.baseUrl, args.apiKey, args.timeoutMs,);
  const metaPath = metaPathFor(args.out,);
  const meta = {
    captured_at: new Date().toISOString(),
    base: new URL(args.baseUrl,).host,
    comfyui_version: stats.comfyuiVersion,
    frontend_version: stats.frontendVersion,
    templates_version: stats.templatesVersion,
    python_version: stats.pythonVersion,
    pytorch_version: stats.pytorchVersion,
    class_count: classCount,
    snapshot_sha256: digest,
    server_head: null,
    server_dirty: null,
    pack_manifest_sha256: null,
  };
  await writeAtomic(metaPath, `${JSON.stringify(meta, null, 2,)}\n`,);

  const parseStart = performance.now();
  JSON.parse(text,);
  const parseMs = Math.round(performance.now() - parseStart,);
  console.log(`snapshot_sha256 : ${digest}`,);
  console.log(`class_count     : ${classCount}`,);
  console.log(`bytes           : ${Buffer.byteLength(text, "utf8",)}`,);
  console.log(`parse_ms        : ${parseMs}`,);
  console.log(`total_ms        : ${Math.round(performance.now() - started,)}`,);
  console.log(`wrote           : ${args.out}`,);
  console.log(`wrote           : ${metaPath}`,);
  return 0;
}

if (import.meta.main) {
  process.exit(await main(),);
}
