<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Windows tree-prefix separator and EOL siblings (R1/R5/R7)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** platform differences, verification owed

**Summary:**

Grouped Windows portability siblings R1/R5/R7: tree-prefix rendering assumes POSIX separators, and related line-ending handling drifts on Windows. Fix the separator/EOL handling as one grouped leg so Windows output matches POSIX output byte-for-byte where it should.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (Windows tree-prefix separator + EOL siblings R1/R5/R7) citing FOLLOWUPS-research-1216.md S1. Grouped as one ticket per the merged hierarchy row; sibling identifiers R1/R5/R7 refer to the research scout numbering in FOLLOWUPS-research-1216.md.

**Acceptance Criteria:**

- [ ] R1: tree-prefix separator independent of platform path separator (no hardcoded POSIX separator assumptions on Windows)
- [ ] R5: EOL handling consistent on Windows (no stray CRLF/LF mixing in tree/file output)
- [ ] R7: remaining grouped Windows sibling from the R1/R5/R7 set fixed in the same pass
- [ ] Windows-path regression tests cover separator and EOL rendering
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: eabe578
