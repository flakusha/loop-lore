// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin cron jobs panel state.
 *
 *   GET  /api/v1/admin/cron/jobs        — scheduled job statuses
 *   POST /api/v1/admin/cron/jobs/:name/run — manual trigger
 *
 * A 503 means the scheduler is not running (not an error in the job list):
 * the panel shows a distinct "scheduler not running" notice instead of the
 * generic error path.
 */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "admin-cron", },);

/** Status row from GET /api/v1/admin/cron/jobs. */
export interface CronJobStatus {
  name: string;
  schedule: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

export const adminCron = {
  cronJobs: [] as CronJobStatus[],
  loadingCronJobs: false,
  /** Set only for HTTP 503 — the scheduler is not running. */
  cronSchedulerUnavailable: false,
  cronError: "",
  runningCronJob: "",

  /**
   * @returns {Promise<void>}
   */
  async loadCronJobs() {
    this.loadingCronJobs = true;
    this.cronError = "";
    this.cronSchedulerUnavailable = false;
    try {
      const res = await apiFetch("/api/v1/admin/cron/jobs", {
        headers: { Accept: "application/json", },
      },);

      const jobs = await safeResponseJson(res,);
      if (jobs === null) { throw new Error("Malformed JSON response",); }
      this.cronJobs = Array.isArray(jobs,) ? jobs as CronJobStatus[] : [];
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 503) {
        // Distinct handling: not a load failure, the scheduler is not running.
        this.cronSchedulerUnavailable = true;
        this.cronJobs = [];
        return;
      }

      if (status) {
        this.cronError = getThrownErrorMessage(error, t("toasts.failed",),);
        return;
      }

      log.warn("Network error loading cron jobs",);
      this.cronError = t("toasts.networkError",);
    } finally {
      this.loadingCronJobs = false;
    }
  },

  /**
   * @param {string} name
   * @returns {Promise<void>}
   */
  async runCronJob(name: string,) {
    if (this.runningCronJob) { return; }
    this.runningCronJob = name;
    try {
      await apiFetch(
        `/api/v1/admin/cron/jobs/${encodeURIComponent(name,)}/run`,
        { method: "POST", },
      );

      showToast("success", t("toasts.cronJobTriggered", { name, },),);
      await this.loadCronJobs();
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 503) {
        this.cronSchedulerUnavailable = true;
        showToast("error", t("toasts.schedulerNotRunning",),);
        return;
      }

      if (status) {
        showToast("error", getThrownErrorMessage(error, t("toasts.failed",),),);
        return;
      }

      showToast("error", t("toasts.networkError",),);
    } finally {
      this.runningCronJob = "";
    }
  },
};

(globalThis as unknown as Record<string, unknown>).adminCron = adminCron;
