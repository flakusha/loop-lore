<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: JWT env-only knob moves into AuthConfig (no behavior change)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** security, config drift

**Summary:**

Move the env-only JWT knob into the typed AuthConfig surface, with no behavior change: values, defaults, and validation output stay identical; only the configuration home changes.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (JWT env-only knob to AuthConfig, no behavior change) citing FOLLOWUPS-intercom-1216.md + FOLLOWUPS-research-1216.md (PLAN S3). Interview defaults Q1a/Q2a/Q5a batch applies (FOLLOWUPS-hier-1216.md header).

**Acceptance Criteria:**

- [ ] JWT knob read from AuthConfig (single typed home); env-only read path removed
- [ ] No behavior change: same defaults, same validation, same effective values for existing env configs
- [ ] Tests assert parity of effective AuthConfig JWT values before/after
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: f2286d7
