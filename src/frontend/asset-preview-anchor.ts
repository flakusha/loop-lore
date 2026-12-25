// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Face-anchor editing inside the asset preview modal: mounts the generic
 * click-to-place editor on the preview image, wired to the transform
 * endpoints of the selected context (sprite by default) with toast
 * notification.
 */
import { safeResponseJson, } from "../utils";
import { jsonBody, } from "./alpine/json";
import { type AnchorContext, mountAnchorEditor, } from "./asset-anchor";
import { detectFaceAnchor, getBrowserFaceDetector, serverFaceResult, } from "./face-detect";
import { feFetch, } from "./fe-fetch";
import { anchorFromTransform, } from "./vn/sprite-anchor";

/** Cleanup for the previous preview image's anchor editor (modal is reused). */
let anchorCleanup: (() => void) | null = null;

/**
 * Click-to-place face-anchor editor over the preview image. Prefills from
 * the resolved transform of the chosen context; each placement PUTs
 * focalPointX/Y back to that context.
 *
 * @param body - Preview body hosting the image.
 * @param assetId - Asset being previewed.
 * @param context - Transform context to read/write (sprite default).
 * @returns {void}
 */
export function mountPreviewAnchorEditor(body: HTMLElement, assetId: string, context: AnchorContext = "sprite",): void {
  anchorCleanup?.();
  anchorCleanup = null;
  const img = body.querySelector("img",);
  if (!img) { return; }
  // Marker is absolutely positioned against this container.
  if (body.style.position !== "absolute" && body.style.position !== "relative") {
    body.style.position = "relative";
  }

  // Context selector lives in the preview modal; switching remounts the editor
  // so the marker prefills from the newly chosen context.
  const select = body.closest?.("#preview-modal",)?.querySelector<HTMLSelectElement>("[data-field='anchor-context']",);
  if (select) {
    if ([...select.options,].some((option,) => option.value === context)) { select.value = context; }
    select.onchange = () => {
      const next = select.value;
      if (next === "sprite" || next === "chat_bubble" || next === "avatar_circle" || next === "gallery") {
        mountPreviewAnchorEditor(body, assetId, next,);
      }
    };
  }

  anchorCleanup = mountAnchorEditor(img, assetId, {
    load: async (id,) => {
      try {
        const res = await feFetch(`/api/v1/assets/${id}/transform?context=${context}`,);
        if (!res.ok) { return null; }
        const body = await safeResponseJson(res,);
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        return anchorFromTransform(body as Parameters<typeof anchorFromTransform>[0],);
      } catch {
        return null;
      }
    },
    save: async (id, point,) => {
      try {
        const res = await feFetch(`/api/v1/assets/${id}/transform`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ context, focalPointX: point.x, focalPointY: point.y, },),
        },);

        return res.ok;
      } catch {
        return false;
      }
    },
    detect: (id, img,) =>
      detectFaceAnchor({
        assetId: id,
        image: img,
        width: img.naturalWidth || img.width || 0,
        height: img.naturalHeight || img.height || 0,
        browser: getBrowserFaceDetector(),
        server: async (assetId,) => {
          try {
            const res = await feFetch(`/api/v1/assets/${assetId}/face-anchor`,);
            return serverFaceResult(res.status, await safeResponseJson(res,),);
          } catch {
            return { status: "failed", };
          }
        },
      },),
    notify: (kind, message,) => {
      void import("./ui").then(({ showToast, },) => {
        showToast(kind, message,);
      },).catch(() => undefined);
    },
  },);
}
