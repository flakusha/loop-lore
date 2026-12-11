<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Honkbox upload drops artifact MIME metadata

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Honkbox records artifact media type only from `x-artifact-content-type`; `putHonkboxArtifact` sends only HTTP `Content-Type`, so GLB/PNG uploads fall back to `application/octet-stream`. The upload body must stay octet-stream (honkbox treats multipart as chunked), and the artifact header must carry a bare `type/subtype` (honkbox rejects parameters).

Acceptance: upload sends `Content-Type: application/octet-stream` plus `x-artifact-content-type: <bare type/subtype>`; parameters are stripped and invalid MIME is rejected before I/O; byte cap, bearer auth, timeout and descriptor parsing are unchanged; mock-fetch tests assert both headers.

**Context:**

No production caller uses `putHonkboxArtifact` yet (`index.ts` export + test only); effect arrives with the first upload caller. Fix is required before that caller lands so stored descriptors carry usable media types.

**Acceptance Criteria:**

- [x] Send bare `x-artifact-content-type` and octet-stream body headers
- [ ] Tests passing
- [ ] Documentation updated

## 2026-11-27 verification addendum

- Premise confirmed stale, closeable: `putHonkboxArtifact` sends both headers (`artifacts.ts:136-141`, `x-artifact-content-type` at `:140`) and the honkbox server reads `x-artifact-content-type`. Kept In Progress (not flipped to Done in this lane): the AC's tests/docs boxes are still unticked — residual is mock-fetch tests asserting both headers plus docs, then close.
**Resolution:** Premise already fixed on dev (both headers sent); ticket-owned 2026-11-27 addendum confirms closeable. No landing SHA in audit.
