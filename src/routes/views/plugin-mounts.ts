// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin UI mount points (FEAT-050) — server-rendered host containers.
 *
 * Views embed `{{plugin:<location>}}` where plugin components should mount;
 * {@link resolvePluginMounts} expands each directive into an inert container
 * per registered web-capable component. Only markup is emitted — binding
 * behaviour is the consumer's responsibility.
 */

import { getComponentsForMountPoint, } from "../../plugins/mount-points";
import { registry, } from "../../plugins/registry";
import type { UIComponentDefinition, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import { escapeHtml, } from "./escape-html";

/** Match `{{plugin:location}}` mount directives. */
const PLUGIN_MOUNT_RE = /\{\{plugin:([-\w.]+)\}\}/g;

/**
 * Render one inert host container. `props` ride in an HTML-escaped JSON data
 * attribute so consumers can bind after hydration.
 * @param component
 * @returns {string}
 */
function renderContainer(component: UIComponentDefinition,): string {
  const props = component.props == null
    ? ""
    : ` data-plugin-props="${escapeHtml(jsonStringifyOr(component.props,),)}"`;

  return `<div class="plugin-mount" data-plugin-component="${escapeHtml(component.name,)}" data-plugin-location="${
    escapeHtml(component.location,)
  }"${props}></div>`;
}

/** Degrade-to-stock notice emitted once per render when a plugin mount fails. */
const PLUGIN_MOUNT_NOTICE =
  `<div class="plugin-mount-notice" role="status">A plugin component failed to load and was skipped.</div>`;

/**
 * Expand every `{{plugin:location}}` directive in `content`. TUI-only
 * components are never mounted into web views; locations without a
 * registered web component render nothing.
 *
 * Degrade-to-stock contract (wave2 #3, contract-only — the §4.10 sandbox
 * host is deferred): a component that throws while mounting loses only its
 * own surface, sibling mounts and the surrounding view render normally, and
 * the user sees a single notice per render. Mount failure never propagates
 * into view rendering and never touches chat data or routes.
 * @param content
 * @returns {string}
 */
export function resolvePluginMounts(content: string,): string {
  let noticeEmitted = false;
  const notice = (): string => {
    if (noticeEmitted) { return ""; }
    noticeEmitted = true;
    return PLUGIN_MOUNT_NOTICE;
  };

  return content.replaceAll(PLUGIN_MOUNT_RE, (_match, location: string,) => {
    let components: UIComponentDefinition[];
    try {
      components = getComponentsForMountPoint(registry.getAllUIComponents(), location,)
        .filter((c,) => c.type !== "tui");
    } catch {
      return notice();
    }

    return components
      .map((c,) => {
        try {
          return renderContainer(c,);
        } catch {
          return notice();
        }
      },)
      .join("",);
  },);
}
