// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin dashboard: six independent GETs plus one confirmed cron run. Each
 * section degrades to its own line: a non-admin sees "admin only" instead of a
 * wall of HTTP errors. Only counts, states and names are rendered — no config
 * values, tokens or secrets. Stale loads are dropped before any repaint.
 */

import { resolveApiBase, } from "../utils/api-base";
import {
  ADMIN_ONLY,
  type AdminResult,
  loadAdminStats,
  loadCronJobs,
  loadHealth,
  loadModerationFlags,
  loadTelemetryAux,
  loadWatchdogEvents,
  type ModerationFlagsView,
  runCronJob,
} from "./admin-status-api";
import { tagsToAnsi, } from "./ansi";
import { API_BASE, } from "./chat";
import { renderFramed, } from "./frame";
import { loadUsage, } from "./harness/api";
import { formatUsage, } from "./harness/display";
import { tuiT, } from "./i18n";
import { escapeMarkup, } from "./markup";
import { type Component, matchesKey, } from "./pi";

import { LOCAL_SERVER_STARTING, } from "./local-server";

/**
 * Admin dashboard: six independent GETs plus one confirmed cron run. Each
 * section degrades to its own line: a non-admin sees "admin only" instead of a
 * wall of HTTP errors. Only counts, states and names are rendered — no config
 * values, tokens or secrets. Stale loads are dropped before any repaint.
 */

/** Construction options for {@link AdminStatusOverlay}. */
export interface AdminStatusOverlayOptions {
  sessionToken?: string;
  onRequestRender?: () => void;
  getViewportRows?: () => number;
  /** Resolves when the bounded local-server boot settles. */
  whenServerReady?: () => Promise<unknown>;
}

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Key hints restored after a load or a cancelled confirmation. */
const DEFAULT_STATUS = "r: refresh | 1-9: run cron | Esc: close";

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

/** Web admin surface that resolves a moderation flag (read-only pointer). */
const MODERATION_REVIEW_PATH = "/views/nsfw-moderation";

/**
 * Read-only Moderation block: pending head line, up to three flag reasons,
 * and the web admin path that resolves them. Failure arms carry no server
 * body — the loader only ever returns HTTP codes or the admin-only line.
 * @param result - moderation flag queue result
 * @returns {string[]}
 */
function moderationLines(result: AdminResult<ModerationFlagsView>,): string[] {
  if (!result.ok) { return [`Moderation: ${result.error}`,]; }
  return [
    `Moderation: ${result.data.total} pending`,
    ...result.data.flags.slice(0, 3,).map((flag,) => `  ${safe(flag.contentType,)}: ${safe(flag.flagReason,)}`),
    `  review: ${resolveApiBase(API_BASE,)}${MODERATION_REVIEW_PATH}`,
  ];
}

/** Full-screen overview with one confirmed cron write. */
export class AdminStatusOverlay implements Component {
  focused = false;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private lines: string[] = [];
  private status = DEFAULT_STATUS;
  private refreshSeq = 0;
  private cronJobNames: string[] = [];
  private pendingCronJob: string | null = null;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly whenServerReady: () => Promise<unknown>;

  /** @param options - session token and repaint hooks */
  constructor(options: AdminStatusOverlayOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.whenServerReady = options.whenServerReady ?? (async (): Promise<void> => undefined);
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
      ...renderFramed({ title: "Admin dashboard", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
      ` ${safe(tuiT("tui.adminFooter", { url: `${resolveApiBase(API_BASE,)}/admin`, },),)}`,
    ];
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }
    if (this.pendingCronJob !== null) {
      if (matchesKey(data, "y",)) {
        const name = this.pendingCronJob;
        this.pendingCronJob = null;
        void this.triggerCronJob(name,);
      } else if (matchesKey(data, "n",)) {
        this.pendingCronJob = null;
        this.status = DEFAULT_STATUS;
        this.requestRender();
      }

      return;
    }

    if (matchesKey(data, "r",)) {
      void this.refresh();
      return;
    }

    if (/^[1-9]$/.test(data,)) {
      const name = this.cronJobNames[Number(data,) - 1];
      if (name !== undefined) {
        this.pendingCronJob = name;
        this.status = `Run cron ${safe(name,)}? y: confirm | n: cancel`;
        this.requestRender();
      }
    }
  }

  /** Show the frame and load all sections. */
  show(): void {
    this.visibleFlag = true;
    this.pendingCronJob = null;
    void this.refresh();
  }

  /** Hide the frame. */
  hide(): void {
    this.visibleFlag = false;
    this.pendingCronJob = null;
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

  /** Reload every section independently; older results never repaint. */
  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    this.status = LOCAL_SERVER_STARTING;
    this.lines = [LOCAL_SERVER_STARTING,];
    this.pendingCronJob = null;
    this.requestRender();
    await this.whenServerReady();
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    const [statsSettled, healthSettled, watchdogSettled, cronSettled, auxSettled, usageSettled, moderationSettled,] =
      await Promise.allSettled([
        loadAdminStats(this.sessionToken,),
        loadHealth(this.sessionToken,),
        loadWatchdogEvents(this.sessionToken,),
        loadCronJobs(this.sessionToken,),
        loadTelemetryAux(this.sessionToken,),
        loadUsage(this.sessionToken,),
        loadModerationFlags(this.sessionToken,),
      ],);

    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    // A rejected fetch is one degraded section, never a rejected refresh.
    const stats = unwrap(statsSettled,);
    const health = unwrap(healthSettled,);
    const watchdog = unwrap(watchdogSettled,);
    const cron = unwrap(cronSettled,);
    const aux = unwrap(auxSettled,);
    const usage = unwrap(usageSettled,);
    const moderation = unwrap(moderationSettled,);

    const denied = [stats, health, watchdog, cron, aux, usage, moderation,].some((result,) =>
      !result.ok && (result.status === 403 || result.error === ADMIN_ONLY)
    );

    this.cronJobNames = denied ? [] : cron.ok ? cron.data.slice(0, 9,).map((job,) => job.name) : [];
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
            data.slice(0, 9,).map((job, index,) =>
              `${index + 1}.${safe(job.name,)}:${job.enabled ? "on" : "off"}`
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
      ...moderationLines(moderation,),
      ...text(usage, (data,) => formatUsage(data.items,),).split("\n",),
    ];

    this.status = DEFAULT_STATUS;
    this.requestRender();
  }

  /** POST one named cron job after the y-confirmation in handleInput. */
  private async triggerCronJob(name: string,): Promise<void> {
    const seq = this.refreshSeq;
    this.status = `Running cron ${safe(name,)}…`;
    this.requestRender();
    const result = await runCronJob(this.sessionToken, name,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    // Never render the job's result payload — it can carry server details.
    this.status = result.ok
      ? `Cron ${safe(name,)}: triggered`
      : `Cron ${safe(name,)}: ${safe(result.error,)}`;

    this.requestRender();
  }
}
