// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export const PROTECTED_PATHS: Record<string, string[]> = {
  linux: [
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/boot",
    "/sys",
    "/proc",
    "/dev",
    "/lib",
    "/lib64",
    "/opt",
    "/root",
    "/var/log",
    "/var/run",
  ],
  darwin: ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/var", "/private/etc", "/private/var",],
  win32: ["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData", "C:\\System32",],
};

export function isProtectedSystemPath(p: string, platform: string = process.platform,): boolean {
  const normalized = p.replace(/\\/g, "/",).toLowerCase();
  const protectedRoots = (PROTECTED_PATHS[platform] || PROTECTED_PATHS.linux)!;
  return protectedRoots.some(root => {
    const r = root.replace(/\\/g, "/",).toLowerCase();
    return normalized === r || normalized.startsWith(r + "/",);
  },);
}
