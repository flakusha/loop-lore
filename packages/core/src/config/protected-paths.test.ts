import { describe, expect, test, } from "bun:test";
import { isProtectedSystemPath, PROTECTED_PATHS, } from "./protected-paths";

describe("isProtectedSystemPath", () => {
  test("detects /etc", () => {
    expect(isProtectedSystemPath("/etc/passwd", "linux",),).toBe(true,);
    expect(isProtectedSystemPath("/etc", "linux",),).toBe(true,);
  });

  test("allows safe paths", () => {
    expect(isProtectedSystemPath("/tmp/foo", "linux",),).toBe(false,);
    expect(isProtectedSystemPath("/home/user/data", "linux",),).toBe(false,);
  });

  test("case-insensitive", () => {
    expect(isProtectedSystemPath("/ETC/foo", "linux",),).toBe(true,);
  });

  test("win32 protected", () => {
    expect(isProtectedSystemPath("C:\\Windows\\System32", "win32",),).toBe(true,);
    expect(isProtectedSystemPath("C:/windows/foo", "win32",),).toBe(true,);
  });
});

describe("PROTECTED_PATHS", () => {
  test("every listed root is detected as protected on its platform", () => {
    for (const [platform, roots,] of Object.entries(PROTECTED_PATHS,)) {
      for (const root of roots) {
        expect(isProtectedSystemPath(root, platform,),).toBe(true,);
      }
    }
  });
});
