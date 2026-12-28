// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── World import/export — separate module so pages/worlds.ts stays < 250 lines ──
import { safeResponseJson, } from "../../utils";
import { t, } from "../alpine/i18n";
import { jsonBody, safeJsonParse, } from "../alpine/json";
import { eventTarget, refreshHtmx, } from "../dom";
import { feFetch, } from "../fe-fetch";
import { showToast, } from "../ui";

// Import a WorldBundle (.world.json) — POST the parsed JSON to /api/v1/import/world
globalThis.importWorld = async function(event: Event,) {
  event.preventDefault();
  const form = eventTarget<HTMLFormElement>(event,);
  const input = form?.querySelector<HTMLInputElement>("#world-import-file-input",);
  const file = input?.files?.[0];
  if (!form || !file) {
    showToast("error", t("toasts.worldImportSelectFile",),);
    return;
  }

  const parsed = safeJsonParse(await file.text(),);
  if (!parsed.ok) {
    showToast("error", t("toasts.worldImportInvalidJson",),);
    return;
  }

  const bundle = parsed.value;
  if (typeof bundle !== "object" || bundle === null || !("world" in (bundle as Record<string, unknown>))) {
    showToast("error", t("toasts.worldImportMissingWorld",),);
    return;
  }

  try {
    const res = await feFetch("/api/v1/import/world", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(bundle as Record<string, unknown>,),
    },);

    // feFetch THROWS on any non-2xx (it never hands back the Response), so
    // the API's own error message is unreachable here — surface the thrown
    // error instead of a blanket "Network error".
    const parsed2 = await safeResponseJson(res,) as any;
    if (parsed2 === null) { throw new Error("Malformed JSON response",); }
    const data = parsed2 as { id: string; imported: Record<string, number> };
    document.querySelector("#import-world-modal",)?.classList.remove("open",);
    let totalImported = 0;
    const counts = data.imported ?? {};
    for (const key of Object.keys(counts,)) {
      totalImported += typeof counts[key] === "number" ? counts[key] : 0;
    }

    showToast("success", t("toasts.worldImported", { count: totalImported, },),);
    refreshHtmx("#world-list",);
  } catch (error) {
    const status = (error as { status?: number }).status;
    const message = error instanceof Error ? error.message : t("toasts.failed",);
    showToast(
      "error",
      status
        ? t("toasts.worldImportFailed", { status, message, },)
        : message,
    );
  }
};

// Export a world as a .world.json bundle — backend GET /api/v1/worlds/:id/export
globalThis.exportWorld = function(worldId: string,) {
  globalThis.location.assign(`/api/v1/worlds/${encodeURIComponent(worldId,)}/export`,);
};
