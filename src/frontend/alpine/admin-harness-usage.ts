// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Usage-ledger + breaker fetch for the Harness tab.
 *
 * Split from `admin-harness.ts` like the other harness slices, to keep that
 * file under its size ceiling. `/harness/usage` was already served but had
 * no decoder; this slice owns the rows and the fetch. A 503 leaves the
 * section empty without blanking the runs table.
 */
import { JSON_HEADERS, } from "./admin-harness-detail";
import {
  decodeHarnessAdminSignals,
  HarnessLedgerResponse,
  type HarnessLedgerRow,
  HarnessUsageResponse,
  type HarnessUsageRow,
} from "./admin-harness-schema";
import { t, } from "./i18n";
import { parseOr, } from "./validation";

const LEDGER_URL = "/api/v1/harness/ledger";
const USAGE_URL = "/api/v1/harness/usage";
const METRICS_URL = "/api/v1/harness/metrics";

/** Slice of tab state owned here. */
export interface HarnessUsageState {
  harnessLedgerRows: HarnessLedgerRow[];
  harnessUsageRows: HarnessUsageRow[];
  harnessAdminSignals: string[];
}

/** The Alpine-facing slice: state plus the loader the panel binds. */
export const harnessUsage = {
  harnessLedgerRows: [] as HarnessLedgerRow[],
  harnessUsageRows: [] as HarnessUsageRow[],
  harnessAdminSignals: [] as string[],

  async loadHarnessUsage(this: HarnessUsageState,): Promise<void> {
    const [ledgerRes, usageRes, metricsRes,] = await Promise.allSettled([
      apiFetch(LEDGER_URL, JSON_HEADERS,),
      apiFetch(USAGE_URL, JSON_HEADERS,),
      apiFetch(METRICS_URL,),
    ],);

    if (ledgerRes.status === "fulfilled" && ledgerRes.value.ok) {
      const data = parseOr(
        HarnessLedgerResponse,
        await ledgerRes.value.json(),
        { items: [] as HarnessLedgerRow[], },
        () => {
          showToast("error", t("harness.errorShape",),);
        },
      );

      this.harnessLedgerRows = data.items;
    } else {
      this.harnessLedgerRows = [];
    }

    if (usageRes.status === "fulfilled" && usageRes.value.ok) {
      const data = parseOr(
        HarnessUsageResponse,
        await usageRes.value.json(),
        { items: [] as HarnessUsageRow[], },
        () => {
          showToast("error", t("harness.errorShape",),);
        },
      );

      this.harnessUsageRows = data.items;
    } else {
      this.harnessUsageRows = [];
    }

    if (metricsRes.status === "fulfilled" && metricsRes.value.ok) {
      this.harnessAdminSignals = decodeHarnessAdminSignals(await metricsRes.value.text(),);
    } else {
      this.harnessAdminSignals = [];
    }
  },
};
