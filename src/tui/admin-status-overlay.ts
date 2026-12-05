// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only admin dashboard. Six independent GETs, each degraded to its own
 * line: a non-admin sees "admin only" instead of a wall of HTTP errors. Only
 * counts, states and names are rendered — no config values, tokens or secrets.
 */

import {
  ADMIN_ONLY,
  type AdminResult,
  loadAdminStats,
  loadCronJobs,
  loadHealth,
  loadTelemetryAux,
  loadWatchdogEvents,
} from "./admin-status-api";
import { tagsToAnsi, } from "./ansi";
import { renderFramed, } from "./frame";
import { loadUsage, } from "./harness/api";
import { formatUsage, } from "./harness/display";
import { escapeMarkup, } from "./markup";
import { type Component, matchesKey, } from "./pi";

/** Construction options for {@link AdminStatusOverlay}. */
export interface AdminStatusOverlayOptions {
  sessionToken?: string;
  onRequestRender?: () => void;
  getViewportRows?: () => number;
}

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** @param T - payload type */
function text<T,>(result: AdminResult<T>, render: (data: T,) => string,): string {
  return result.ok ? render(result.data,) : result.error;
}

/** Convert an unexpected fetch rejection into the loaders' failure shape. */
function unwrap<T,>(result: PromiseSettledResult<AdminResult<T>>,): AdminResult<T> {
  return result.status === "fulfilled"
    ? result.value
    : { ok: false, error: result.reason instanceof Error ? result.reason.message : String(result.reason,), };
}

/** @param value - server string that may contain blessed markup */
function safe(value: string | null | undefined,): string {
  return escapeMarkup(value ?? "—",);
}

/** Full-screen read-only overview. */
export class AdminStatusOverlay implements Component {
  focused = false;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private lines: string[] = [];
  private status = "r: refresh | Esc: close";
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;

  /** @param options - session token and repaint hooks */
  constructor(options: AdminStatusOverlayOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    const body = this.lines.slice(0, bodyHeight,);
    while (body.length < bodyHeight) { body.push("",); }
    return [
      ...renderFramed({ title: "Admin dashboard (read-only)", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
    ];
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (this.visibleFlag && matchesKey(data, "r",)) { void this.refresh(); }
  }

  /** Show the frame and load all sections. */
  show(): void {
    this.visibleFlag = true;
    void this.refresh();
  }

  /** Hide the frame. */
  hide(): void {
    this.visibleFlag = false;
    this.requestRender();
  }

  /** @returns true when the frame was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the frame is currently shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Reload every section independently. */
  async refresh(): Promise<void> {
    this.status = "loading…";
    this.lines = [];
    this.requestRender();

    const [statsSettled, healthSettled, watchdogSettled, cronSettled, auxSettled, usageSettled,] = await Promise
      .allSettled([
        loadAdminStats(this.sessionToken,),
        loadHealth(this.sessionToken,),
        loadWatchdogEvents(this.sessionToken,),
        loadCronJobs(this.sessionToken,),
        loadTelemetryAux(this.sessionToken,),
        loadUsage(this.sessionToken,),
      ],);

    // A rejected fetch is one degraded section, never a rejected refresh.
    const stats = unwrap(statsSettled,);
    const health = unwrap(healthSettled,);
    const watchdog = unwrap(watchdogSettled,);
    const cron = unwrap(cronSettled,);
    const aux = unwrap(auxSettled,);
    const usage = unwrap(usageSettled,);

    const denied = [stats, health, watchdog, cron, aux, usage,].some((result,) =>
      !result.ok && (result.status === 403 || result.error === ADMIN_ONLY)
    );

    this.lines = denied ? [ADMIN_ONLY,] : [
      `Overview: ${
        text(stats, (data,) =>
          `users ${data.users} | chats ${data.chats} | messages ${data.messages} | characters ${data.characters} | assets ${data.assets} | worlds ${data.worlds}`,)
      }`,
      `Health: ${
        text(health, (data,) =>
          `${safe(data.status,)} | uptime ${data.uptime}s | providers ${data.providers?.length ?? 0}`,)
      }`,
      `Watchdog: ${
        text(watchdog, (data,) =>
          `${safe(data.state,)} | ${
            data.events.slice(0, 3,).map((event,) =>
              `${safe(event.decision_kind,)}@${event.at_ms}`
            ).join(" ",)
          }`,)
      }`,
      `Cron: ${
        text(cron, (data,) =>
          `${data.length} jobs | ${
            data.slice(0, 3,).map((job,) =>
              `${safe(job.name,)}:${job.enabled ? "on" : "off"}`
            ).join(" ",)
          }`,)
      }`,
      `Aux telemetry: ${
        text(aux, (data,) =>
          `${data.total} calls | ${
            data.aggregates.slice(0, 3,).map((row,) =>
              `${safe(row.task,)} ${row.totalCalls}/${row.failureCount} failed`
            ).join(" ",)
          }`,)
      }`,
      ...text(usage, (data,) => formatUsage(data.items,),).split("\n",),
    ];

    this.status = "r: refresh | Esc: close";
    this.requestRender();
  }
}
