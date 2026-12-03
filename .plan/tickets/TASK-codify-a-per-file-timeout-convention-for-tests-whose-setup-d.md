<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Codify a per-file timeout convention for tests whose setup does real I/O

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Only two setDefaultTimeout precedents exist in the whole repo (src/assistant/prompt/sections/memories-keyphrase.test.ts:29 and src/routes/admin/federation.test.ts:38), both at module top level immediately after the imports with a one-line why-comment; none exist in packages/. The convention and the Bun mechanics behind it are undocumented, so each new I/O-heavy test file rediscovers them by failing a finalize.

The mechanics, each proven by a probe (probe files + captured output are archived at .tmp/research/timeout-budgets-artifacts-2026-12-03/):

- Bun's CLI --timeout N covers beforeAll/beforeEach hooks as well as test bodies. Proof: out-global.txt (7s hook, global 20000 -> PASS 7.00s); control at the 5000ms default: out-scope.txt (FAIL 5001.28ms).
- A per-test third-argument timeout test(name, fn, N) does NOT cover hooks. Proof: out-A.txt (FAIL 5001.28ms), out-hookpertest.txt (FAIL 6999.17ms).
- Only a FILE-LEVEL setDefaultTimeout(N) raises a hook budget above a global flag; a describe-scoped setDefaultTimeout does not cover an outer file-level hook. Proof: out-sync-hook-sdt2.txt (PASS 21.00s) vs out-outer-hook.txt (FAIL 5001.32ms).
- A file-level setDefaultTimeout overrides a lower global --timeout; a per-test argument overrides the file-level budget for the body. Proof: out-sdtglobal.txt, out-sdtpertest.txt.
- A synchronous blocking hook cannot be interrupted: Bun lets it finish and reports the overrun afterwards, so a hook-timeout failure's reported duration is the hook's real wall time. Proof: out-sync.txt (FAIL 7001.71ms).
- A file-level setDefaultTimeout does not leak into sibling files and works under --isolate. Proof: out-leak.txt, out-isolate-sdt.txt.

The value ladder: 30_000 is the repo-dominant existing budget value; use it for a file whose setup does real I/O (fresh file-backed SQLite DB, migrations plus fsync), which costs 55-267ms idle but up to 10.4s under finalize load.

Acceptance criteria:

- [ ] The convention (file-level setDefaultTimeout(N,) at module top level with a one-line why-comment; N = 30_000 for I/O-heavy files) is written down where the repo's test conventions live
- [ ] The Bun mechanics above are recorded so the next agent does not re-derive them
- [ ] The convention is stated for packages/ as well as src/

**Related:** .plan/tickets/BUG-i-o-heavy-db-test-files-exceed-bun-s-5s-default-per-test-tim.md, .tmp/research/test-timeout-budgets-2026-12-03.md

**Context:**

The convention and the Bun mechanics behind it are undocumented, so each new I/O-heavy test
file rediscovers them by failing a finalize. The mechanics, each proven by a probe (probe
files + captured output archived at .tmp/research/timeout-budgets-artifacts-2026-12-03/):

- Bun's CLI --timeout N covers beforeAll/beforeEach hooks as well as test bodies. Proof: out-global.txt (7s hook, global 20000 -> PASS 7.00s); control at the 5000ms default: out-scope.txt (FAIL 5001.28ms).
- A per-test third-argument timeout test(name, fn, N) does NOT cover hooks. Proof: out-A.txt (FAIL 5001.28ms), out-hookpertest.txt (FAIL 6999.17ms).
- Only a FILE-LEVEL setDefaultTimeout(N) raises a hook budget above a global flag; a describe-scoped setDefaultTimeout does not cover an outer file-level hook. Proof: out-sync-hook-sdt2.txt (PASS 21.00s) vs out-outer-hook.txt (FAIL 5001.32ms).
- A file-level setDefaultTimeout overrides a lower global --timeout; a per-test argument overrides the file-level budget for the body. Proof: out-sdtglobal.txt, out-sdtpertest.txt.
- A synchronous blocking hook cannot be interrupted: Bun lets it finish and reports the overrun afterwards, so a hook-timeout failure's reported duration is the hook's real wall time. Proof: out-sync.txt (FAIL 7001.71ms).
- A file-level setDefaultTimeout does not leak into sibling files and works under --isolate. Proof: out-leak.txt, out-isolate-sdt.txt.

The value ladder: 30_000 is the repo-dominant existing budget value; use it for a file whose
setup does real I/O (fresh file-backed SQLite DB, migrations plus fsync), which costs
55-267ms idle but up to 10.4s under finalize load.

**Acceptance Criteria:**

- [ ] The convention (file-level setDefaultTimeout(N,) at module top level with a one-line why-comment; N = 30_000 for I/O-heavy files) is written down where the repo's test conventions live
- [ ] The Bun mechanics above are recorded so the next agent does not re-derive them
- [ ] The convention is stated for packages/ as well as src/
