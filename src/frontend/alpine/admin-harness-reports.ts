// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tooling-failure report list for the Harness tab. Read-only: the store is
 * instance-scoped and server-paginated. A failure renders inline without
 * blanking the runs table, like the other harness slices.
 */
import { safeResponseJson, } from "../../utils";
import {
  harnessFailure,
  harnessThrownMessage,
  JSON_HEADERS,
  log,
} from "./admin-harness-detail";
import {
  type HarnessReportRow,
  HarnessReportsNullable,
} from "./admin-harness-schema";
import { t, } from "./i18n";
import { parseOr, } from "./validation";

const REPORTS_URL = "/api/v1/harness/reports?limit=50";

/** Slice of tab state owned here. */
export interface HarnessReportsState {
  harnessReportRows: HarnessReportRow[];
  loadingHarnessReports: boolean;
  harnessReportsError: string;
}

/** The Alpine-facing slice: state plus the loader the panel binds. */
export const harnessReports = {
  harnessReportRows: [] as HarnessReportRow[],
  loadingHarnessReports: false,
  harnessReportsError: "",

  /**
   * Fetch and decode the report list; every failure clears stale rows.
   * @returns {Promise<void>}
   */
  async loadHarnessReports(this: HarnessReportsState,): Promise<void> {
    this.loadingHarnessReports = true;
    this.harnessReportsError = "";
    try {
      const res = await apiFetch(REPORTS_URL, JSON_HEADERS,);
      const failure = await harnessFailure(res, "harness.reports.loadFailed",);
      if (failure !== null) {
        this.harnessReportRows = [];
        this.harnessReportsError = failure;
        return;
      }

      const data = parseOr(HarnessReportsNullable, await safeResponseJson(res,), null, () => {
        showToast("error", t("harness.errorShape",),);
      },);

      if (data === null) {
        this.harnessReportRows = [];
        this.harnessReportsError = t("harness.errorShape",);
        return;
      }

      this.harnessReportRows = data.items;
    } catch (error) {
      log.warn("Harness reports request failed", { error: String(error,), },);
      this.harnessReportRows = [];
      this.harnessReportsError = harnessThrownMessage(error, "harness.reports.loadFailed",);
    } finally {
      this.loadingHarnessReports = false;
    }
  },
};
