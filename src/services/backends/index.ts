// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import {
  BINARY_CANDIDATES,
  binaryResolutionHint,
  findBinary,
  type FindBinaryOptions,
  waitForHealth,
} from "../external-server-utils";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type BackendId =
  | "sqlite"
  | "llama-server"
  | "sd-server"
  | "llama-swap"
  | "honkbox"
  | "python"
  | "blender"
  | "comfyui"
  | "vllm";
export type BinaryType = keyof typeof BINARY_CANDIDATES;
export type ProvisionMode = "none" | "self" | "advise";
export type BackendStatus =
  | "builtin"
  | "found"
  | "missing"
  | "unavailable"
  | "disabled"
  | "reachable"
  | "unreachable"
  | "invalid-config";

export interface BackendEntry {
  id: BackendId;
  /** Resolver vocabulary from BINARY_CANDIDATES; absent for builtin/URL backends. */
  binaryType?: BinaryType;
  binaries: string[];
  installRoot: string;
  defaultPort: number;
  healthPath: string;
  installHint: string;
  provisionMode: ProvisionMode;
  legacy: boolean;
}

export const BACKENDS: BackendEntry[] = [
  {
    id: "sqlite",
    binaries: [],
    installRoot: "",
    defaultPort: 0,
    healthPath: "",
    installHint: "bundled",
    provisionMode: "none",
    legacy: false,
  },
  {
    id: "llama-server",
    binaryType: "llama-cpp",
    binaries: ["llama-server",],
    installRoot: "~/.local/bin",
    defaultPort: 8080,
    healthPath: "/health",
    installHint: "install llama.cpp",
    provisionMode: "self",
    legacy: false,
  },
  {
    id: "sd-server",
    binaryType: "sd-cpp",
    binaries: ["sd-server",],
    installRoot: "~/.local/bin",
    defaultPort: 7860,
    healthPath: "/health",
    installHint: "install sd.cpp",
    provisionMode: "self",
    legacy: false,
  },
  {
    id: "llama-swap",
    binaryType: "llama-swap",
    binaries: ["llama-swap",],
    installRoot: "~/.local/bin",
    defaultPort: 8081,
    healthPath: "/health",
    installHint: "legacy; router-first replacement pending",
    provisionMode: "self",
    legacy: true,
  },
  {
    id: "honkbox",
    binaryType: "honkbox",
    binaries: ["honkbox",],
    installRoot: "~/.local/bin",
    defaultPort: 9010,
    healthPath: "/health",
    installHint: binaryResolutionHint("honkbox",),
    provisionMode: "self",
    legacy: false,
  },
  {
    id: "python",
    binaryType: "python",
    binaries: [...BINARY_CANDIDATES.python,],
    installRoot: "",
    defaultPort: 0,
    healthPath: "",
    installHint: binaryResolutionHint("python",),
    provisionMode: "self",
    legacy: false,
  },
  {
    id: "blender",
    binaryType: "blender",
    binaries: ["blender",],
    installRoot: "~/.local/bin",
    defaultPort: 0,
    healthPath: "",
    installHint: binaryResolutionHint("blender",),
    provisionMode: "self",
    legacy: false,
  },
  {
    id: "comfyui",
    binaries: [],
    installRoot: "",
    defaultPort: 8188,
    healthPath: "/system_stats",
    installHint: "clone the local fork + update_local.py",
    provisionMode: "advise",
    legacy: false,
  },
  {
    id: "vllm",
    binaries: [],
    installRoot: "",
    defaultPort: 8000,
    healthPath: "/health",
    installHint: "docker/podman recipe",
    provisionMode: "advise",
    legacy: false,
  },
];

export interface DetectOptions extends FindBinaryOptions {
  /** Injectable health probe for URL-adopted backends. */
  probe?: (url: string,) => Promise<boolean>;
  /** URL override for a URL-adopted backend (config baseUrl). */
  url?: string;
}

export async function detect(id: BackendId, options: DetectOptions = {},): Promise<BackendStatus> {
  const entry = BACKENDS.find((b,) => b.id === id);
  if (!entry) { return "unavailable"; }
  if (entry.provisionMode === "none") { return "builtin"; }
  if (entry.binaries.length === 0) {
    const url = options.url ?? `http://127.0.0.1:${entry.defaultPort}${entry.healthPath}`;
    const probe = options.probe ?? ((target: string,) => waitForHealth(target, { timeoutMs: 1_000, },));
    return (await probe(url,)) ? "reachable" : "unreachable";
  }

  if (!entry.binaryType) { return "unavailable"; }
  try {
    return findBinary(entry.binaryType, options,) ? "found" : "missing";
  } catch {
    // A bad configured binaryPath is an operator-visible config error, not a crash.
    return "invalid-config";
  }
}

export interface PreflightOptions extends DetectOptions {
  binaryPaths?: Partial<Record<BackendId, string>>;
  urls?: Partial<Record<BackendId, string>>;
}

export interface PreflightRow {
  id: BackendId;
  status: BackendStatus;
  hint?: string;
}

export async function preflight(options: PreflightOptions = {},): Promise<PreflightRow[]> {
  const report: PreflightRow[] = [];
  for (const entry of BACKENDS) {
    const status = await detect(entry.id, {
      ...options,
      binaryPath: options.binaryPaths?.[entry.id],
      url: options.urls?.[entry.id],
    },);

    let hint: string | undefined;
    if (status === "invalid-config") {
      hint = "invalid configured binaryPath; fix or remove it";
    } else if (status === "missing" || status === "unreachable") {
      hint = entry.installHint;
    }

    report.push({ id: entry.id, status, hint, },);
  }

  return report;
}
