// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * PWA manifest/icon contract: the manifest parses, every declared icon is a
 * file served from src/public, and its declared size matches the PNG IHDR.
 */
import { describe, expect, test, } from "bun:test";
import { existsSync, readFileSync, } from "node:fs";
import { join, } from "node:path";

const PUBLIC_DIR = join(import.meta.dir, "..", "..", "public",);
const MANIFEST_PATH = join(PUBLIC_DIR, "manifest.webmanifest",);
const LAYOUT_PATH = join(import.meta.dir, "..", "..", "views", "layout.html",);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10,],);

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface Manifest {
  name: string;
  short_name: string;
  start_url: string;
  display: string;
  icons?: ManifestIcon[];
  share_target?: {
    action: string;
    method: string;
    enctype: string;
    params: { title?: string; text?: string; url?: string };
  };
  file_handlers?: { action: string; accept: Record<string, string[]> }[];
}

/** @returns the IHDR pixel dimensions of a PNG file. */
function pngSize(path: string,): { width: number; height: number } {
  const bytes = readFileSync(path,);
  expect(bytes.subarray(0, 8,),).toEqual(PNG_SIGNATURE,);
  expect(bytes.toString("ascii", 12, 16,),).toBe("IHDR",);
  return { width: bytes.readUInt32BE(16,), height: bytes.readUInt32BE(20,), };
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8",),) as Manifest;

describe("web app manifest", () => {
  test("parses and declares the installable app surface", () => {
    expect(manifest.name,).toBe("loop-lore",);
    expect(manifest.short_name,).toBe("loop-lore",);
    expect(manifest.start_url,).toBe("/views/chat-list",);
    expect(manifest.display,).toBe("standalone",);
  });

  test("declares 192 and 512 PNG icons with purpose any", () => {
    const sizes = (manifest.icons ?? []).map((icon,) => icon.sizes);
    expect(sizes,).toContain("192x192",);
    expect(sizes,).toContain("512x512",);
    for (const icon of manifest.icons ?? []) {
      expect(icon.type,).toBe("image/png",);
      const { purpose, } = icon;
      expect(purpose === "any" || purpose === "maskable",).toBe(true,);
    }
  });

  test("declares 192 and 512 maskable icons alongside the any variants", () => {
    const maskable = (manifest.icons ?? []).filter((icon,) => icon.purpose === "maskable");
    expect(maskable.map((icon,) => icon.src),).toEqual([
      "/img/app-icon-maskable-192.png",
      "/img/app-icon-maskable-512.png",
    ],);

    expect(maskable.map((icon,) => icon.sizes),).toEqual(["192x192", "512x512",],);
  });

  test("every icon resolves to a served file whose PNG size matches", () => {
    expect(manifest.icons?.length,).toBeGreaterThanOrEqual(2,);
    for (const icon of manifest.icons ?? []) {
      const file = join(PUBLIC_DIR, icon.src,);
      expect(existsSync(file,),).toBe(true,);
      const { width, height, } = pngSize(file,);
      expect(`${width}x${height}`,).toBe(icon.sizes,);
    }
  });

  test("declares a share target into the characters import intake", () => {
    const share = manifest.share_target;
    expect(share?.method,).toBe("GET",);
    expect(share?.params.url,).toBe("url",);
    expect(share?.action,).toContain("/views/characters",);
    const url = new URL(share?.action ?? "", "https://example.test",);
    expect(url.pathname,).toBe("/views/characters",);
    expect(url.searchParams.get("pwa",),).toBe("share",);
  });

  test("declares file handlers for the importer's accepted extensions", () => {
    const handler = manifest.file_handlers?.[0];
    expect(handler?.action,).toBe("/views/characters",);
    const extensions = Object.values(handler?.accept ?? {},).flat();
    for (const ext of [".json", ".png", ".yaml", ".yml", ".toml", ".charx",]) {
      expect(extensions,).toContain(ext,);
    }
  });

  test("layout links an apple-touch-icon that exists", () => {
    const layout = readFileSync(LAYOUT_PATH, "utf8",);
    const match = /rel="apple-touch-icon" href="([^"]+)"/.exec(layout,);
    const href = match?.[1];
    if (href === undefined) { throw new Error("layout is missing apple-touch-icon",); }
    expect(existsSync(join(PUBLIC_DIR, href,),),).toBe(true,);
  });
});
