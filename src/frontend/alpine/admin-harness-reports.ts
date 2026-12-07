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

const REPORTS_URL = "/api/v1/harness/reports";
/** Page size sent as ?limit; the route caps it at 200. */
const REPORTS_PAGE_SIZE = 50;

/** Slice of tab state owned here. */
export interface HarnessReportsState {
  harnessReportRows: HarnessReportRow[];
  /** Unpaginated count returned with each page. */
  harnessReportsTotal: number;
  /** Current ?offset, advanced by the Prev/Next controls. */
  harnessReportsOffset: number;
  /** Requested page size, shared by the loader and the template. */
  harnessReportsPageSize: number;
  loadingHarnessReports: boolean;
  harnessReportsError: string;
}

/** State plus the loader, so paging methods re-fetch through one path. */
type HarnessReportsSlice = HarnessReportsState & {
  loadHarnessReports(): Promise<void>;
};

/** The Alpine-facing slice: state plus the loader the panel binds. */
export const harnessReports = {
  harnessReportRows: [] as HarnessReportRow[],
  harnessReportsTotal: 0,
  harnessReportsOffset: 0,
  harnessReportsPageSize: REPORTS_PAGE_SIZE,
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
      const query = `?limit=${this.harnessReportsPageSize}&offset=${this.harnessReportsOffset}`;
      const res = await apiFetch(`${REPORTS_URL}${query}`, JSON_HEADERS,);
      const failure = await harnessFailure(res, "harness.reports.loadFailed",);
      if (failure !== null) {
        this.harnessReportRows = [];
        this.harnessReportsTotal = 0;
        this.harnessReportsError = failure;
        return;
      }

      const data = parseOr(HarnessReportsNullable, await safeResponseJson(res,), null, () => {
        showToast("error", t("harness.errorShape",),);
      },);

      if (data === null) {
        this.harnessReportRows = [];
        this.harnessReportsTotal = 0;
        this.harnessReportsError = t("harness.errorShape",);
        return;
      }

      this.harnessReportRows = data.items;
      this.harnessReportsTotal = data.total;
    } catch (error) {
      log.warn("Harness reports request failed", { error: String(error,), },);
      this.harnessReportRows = [];
      this.harnessReportsTotal = 0;
      this.harnessReportsError = harnessThrownMessage(error, "harness.reports.loadFailed",);
    } finally {
      this.loadingHarnessReports = false;
    }
  },

  /** Step one page back; the offset floors at zero. */
  async prevHarnessReports(this: HarnessReportsSlice,): Promise<void> {
    this.harnessReportsOffset = Math.max(0, this.harnessReportsOffset - this.harnessReportsPageSize,);
    await this.loadHarnessReports();
  },

  /** Step one page forward; the button is disabled past the last page. */
  async nextHarnessReports(this: HarnessReportsSlice,): Promise<void> {
    this.harnessReportsOffset += this.harnessReportsPageSize;
    await this.loadHarnessReports();
  },
};
