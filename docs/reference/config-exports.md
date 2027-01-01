<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Config Exports

Two admin-only exports exist:

- **Export DB system_config (YAML/TOML)** — downloads the rows stored in the
  `system_config` table as YAML or TOML. Admin-only.
- **Export effective merged config (JSON, redacted diagnostic snapshot)** —
  merges the live file config with stored `system_config` rows (stored wins on
  overlap) and returns JSON. Admin-only.

Redaction limits:

- Secret-named keys are redacted into `omitted` and never included.
- `secret:` references are omitted, not materialized.
- This is a diagnostic snapshot, NOT a secret backup.
- No break-glass recovery by default.
