// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for FE call extraction: same-file URL variables (const,
 * `this.<field>`, template literals) and the `fetchWorldJson` helper resolve
 * to concrete paths; unregistered paths/methods still fail matching and
 * unprovable variables stay invisible.
 */

import { describe, expect, test, } from "bun:test";
import { scanBe, } from "./be-routes";
import { extractTsCalls, } from "./fe-calls";
import { samePath, } from "./shared";

const POSITIVE_SRC = `
class LoreView {
  worldId = "";
  base = "/api/v1/worlds/w1";
  editing = false;
  editingId = "";

  async load() {
    await fetchWorldJson(this.worldId, "/lore-entries?pageSize=500");
  }

  async save() {
    const editing = this.editing;
    const url = editing
      ? \`/api/v1/worlds/\${this.worldId}/lore-entries/\${this.editingId}\`
      : \`/api/v1/worlds/\${this.worldId}/lore-entries\`;
    await apiFetch(url, { method: editing ? "PUT" : "POST", });
  }

  async remove(id: string) {
    const url = \`/api/v1/worlds/\${this.worldId}/lore-entries/\${id}\`;
    await apiFetch(url, { method: "DELETE", });
  }

  async fromField() {
    await apiFetch(this.base + "/lore-entries", { method: "POST", });
  }
}
`;

const NEGATIVE_SRC = `
class BadView {
  async bogus() {
    const url = \`/api/v1/no-such-route/zzz\`;
    await apiFetch(url, { method: "POST", });
    const real = \`/api/v1/admin/users\`;
    await apiFetch(real, { method: "PATCH", });
  }
}
async function prior() {
  const url = "/api/v1/admin/users";
  return url;
}
export async function shadowed(url: string) {
  await apiFetch(url, { method: "GET", });
}
export async function hidden(cfg: { url: string }, buildUrl: () => string) {
  const url = buildUrl();
  await apiFetch(url, { method: "GET", });
  await apiFetch(cfg.url, { method: "GET", });
}
`;

describe("extractTsCalls variable URL resolution", () => {
  test("resolves const/template/field URLs and fetchWorldJson paths", () => {
    const calls = extractTsCalls(POSITIVE_SRC, "positive.ts",);
    const found = calls.map((c,) => `${c.method} ${c.path}`).sort();
    expect(found,).toEqual(
      [
        "DELETE /worlds/:param/lore-entries/:param",
        "GET /worlds/:worldId/lore-entries",
        "POST /worlds/:param/lore-entries",
        "POST /worlds/w1/lore-entries",
        "PUT /worlds/:param/lore-entries/:param",
      ].sort(),
    );
    const load = calls.find((c,) => c.method === "GET" && c.path === "/worlds/:worldId/lore-entries");
    expect(load?.queryKeys,).toEqual(["pageSize",],);
  });

  test("resolved world-lore calls clear their BE-no-FE advisories", () => {
    const fe = extractTsCalls(POSITIVE_SRC, "positive.ts",);
    const be = scanBe();
    const advisory = be.filter((r,) => !fe.some((c,) => samePath(c.path, r.path,)));
    const loreRoutes = be.filter((r,) => samePath(r.path, "/worlds/:worldId/lore-entries",));
    expect(loreRoutes.some((r,) => r.method === "GET"),).toBe(true,);
    expect(loreRoutes.some((r,) => r.method === "POST"),).toBe(true,);
    expect(advisory.some((r,) => samePath(r.path, "/worlds/:worldId/lore-entries",)),).toBe(false,);
  });

  test("unregistered resolved paths and methods remain blocking candidates", () => {
    const calls = extractTsCalls(NEGATIVE_SRC, "negative.ts",);
    expect(calls.map((c,) => `${c.method} ${c.path}`).sort(),).toEqual(
      ["PATCH /admin/users", "POST /no-such-route/zzz",].sort(),
    );
    const be = scanBe();
    const bogus = calls.find((c,) => c.path === "/no-such-route/zzz");
    expect(bogus?.method,).toBe("POST",);
    expect(be.filter((r,) => samePath(r.path, "/no-such-route/zzz",)),).toEqual([],);
    const patch = calls.find((c,) => c.method === "PATCH");
    expect(patch?.path,).toBe("/admin/users",);
    expect(be.some((r,) => samePath(r.path, "/admin/users",)),).toBe(true,);
    expect(be.some((r,) => samePath(r.path, "/admin/users",) && r.method === "PATCH"),).toBe(false,);
  });

  test("genuinely unresolvable URL variables stay invisible", () => {
    const calls = extractTsCalls(NEGATIVE_SRC, "negative.ts",);
    expect(calls,).toHaveLength(2,);
  });
});
