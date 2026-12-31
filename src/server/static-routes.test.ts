// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { afterEach, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { buildStaticRoutes, } from "./static-routes";

const tempDirs: string[] = [];

function makePublicDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ll-static-routes-",),);
  tempDirs.push(dir,);
  return dir;
}

function writeFixture(root: string, rel: string, content: string,): void {
  const full = join(root, rel,);
  mkdirSync(dirname(full,), { recursive: true, },);
  writeFileSync(full, content,);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

test("includes only hashed assets with immutable cache headers", async () => {
  const dir = makePublicDir();
  writeFixture(dir, "app-abcdef12.js", "console.log(1)",);
  writeFixture(dir, "plain.js", "plain",);
  writeFixture(dir, join("chunk", "app2-abcd1234.css",), "body{}",);

  const routes = await buildStaticRoutes(dir,);

  expect(Object.keys(routes,),).toEqual(["/app-abcdef12.js", "/chunk/app2-abcd1234.css",],);
  const js = routes["/app-abcdef12.js"]!;
  expect(js.headers.get("Content-Type",),).toBe("application/javascript",);
  expect(js.headers.get("Cache-Control",),).toContain("immutable",);
  expect(Array.from(await js.bytes(),),).toEqual(
    Array.from(new TextEncoder().encode("console.log(1)",),),
  );

  const css = routes["/chunk/app2-abcd1234.css"]!;
  expect(css.headers.get("Content-Type",),).toBe("text/css",);
  expect(css.headers.get("Cache-Control",),).toContain("immutable",);
  expect(await css.text(),).toBe("body{}",);
});

test("returns an empty map when the file cap is exceeded", async () => {
  const dir = makePublicDir();
  writeFixture(dir, "app-abcdef12.js", "a",);
  writeFixture(dir, "app2-abcd1234.css", "b",);

  expect(await buildStaticRoutes(dir, { maxFiles: 1, },),).toEqual({},);
});

test("returns an empty map when the byte cap is exceeded", async () => {
  const dir = makePublicDir();
  writeFixture(dir, "app-abcdef12.js", "123456",);

  expect(await buildStaticRoutes(dir, { maxBytes: 4, },),).toEqual({},);
});

test("returns an empty map for a missing directory", async () => {
  const dir = makePublicDir();

  expect(await buildStaticRoutes(join(dir, "does-not-exist",),),).toEqual({},);
});
