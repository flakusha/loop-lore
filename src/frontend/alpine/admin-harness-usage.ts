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
import { safeResponseJson, } from "../../utils";
import { JSON_HEADERS, } from "./admin-harness-detail";
import {
  decodeHarnessAdminSignals,
  type HarnessLedgerRow,
  HarnessUsageResponse,
  type HarnessUsageRow,
} from "./admin-harness-schema";
import { t, } from "./i18n";
import { parseOr, } from "./validation";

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
    const [usageRes, metricsRes,] = await Promise.allSettled([
      apiFetch(USAGE_URL, JSON_HEADERS,),
      apiFetch(METRICS_URL,),
    ],);

    if (usageRes.status === "fulfilled" && usageRes.value.ok) {
      const data = parseOr(
        HarnessUsageResponse,
        await safeResponseJson(usageRes.value,),
        { items: [] as HarnessUsageRow[], },
        () => {
          showToast("error", t("harness.errorShape",),);
        },
      );

      this.harnessUsageRows = data.items;
      // One source: ledger columns are projected from the unified usage row.
      this.harnessLedgerRows = data.items.map((row,) => ({
        profile: row.profile,
        dispatchesInWindow: row.dispatchesInWindow ?? 0,
        tokensInDay: row.tokensInDay ?? 0,
        quotaResetAt: row.quotaResetAt ?? null,
      }));
    } else {
      this.harnessUsageRows = [];
      this.harnessLedgerRows = [];
    }

    if (metricsRes.status === "fulfilled" && metricsRes.value.ok) {
      this.harnessAdminSignals = decodeHarnessAdminSignals(await metricsRes.value.text(),);
    } else {
      this.harnessAdminSignals = [];
    }
  },
};
