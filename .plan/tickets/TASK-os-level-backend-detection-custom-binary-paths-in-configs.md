<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: OS-level backend detection + custom binary paths in configs

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Detect llama.cpp/sd.cpp/llama-swap binaries per OS (PATH + well-known install locations) and accept pointed/custom versions via config (e.g. [generation.backends.`<id>`].binaryPath). Part of backend auto-provisioner. ComfyUI/vLLM remain advise-only.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
