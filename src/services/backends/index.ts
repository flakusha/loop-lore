// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type BackendId = "sqlite" | "llama-server" | "sd-server" | "llama-swap" | "comfyui" | "vllm";
export type ProvisionMode = "none" | "self" | "advise";
export type BackendStatus = "builtin" | "found" | "missing" | "unavailable" | "disabled";

export interface BackendEntry {
  id: BackendId;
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
    binaries: ["llama-swap",],
    installRoot: "~/.local/bin",
    defaultPort: 8081,
    healthPath: "/health",
    installHint: "legacy; router-first replacement pending",
    provisionMode: "self",
    legacy: true,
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

export function detect(id: BackendId,): BackendStatus {
  const entry = BACKENDS.find((b,) => b.id === id);
  if (!entry) { return "unavailable"; }
  if (entry.provisionMode === "none") { return "builtin"; }
  if (entry.binaries.length === 0) { return entry.provisionMode === "advise" ? "missing" : "unavailable"; }
  const found = entry.binaries.every((b,) => Boolean(Bun.which(b,),));
  return found ? "found" : "missing";
}

export function preflight(): { id: BackendId; status: BackendStatus; hint?: string }[] {
  return BACKENDS.map((b,) => ({
    id: b.id,
    status: detect(b.id,),
    hint: detect(b.id,) === "missing" ? b.installHint : undefined,
  }));
}
