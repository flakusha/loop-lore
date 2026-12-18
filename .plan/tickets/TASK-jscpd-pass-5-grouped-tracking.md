<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: jscpd pass 5 grouped tracking (17 candidate clusters)

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Caveats:** none

**Summary:**

Grouped tracking ticket for jscpd pass 5: deduplicate the 17 candidate clone clusters listed below, one cluster at a time, keeping the jscpd ratchet baseline honest as counts drop. Precondition context: pass-4 lanes E/F are committed-not-landed (f63ada245/bb182a911) and must land and be re-measured before pass 5 starts; dev baseline at filing time is 3777 clones (.tmp/intercom/FOLLOWUPS-hier-1216.md S0/S6).

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-hier-1216.md S6): pass-5 candidates (all NEEDS-FILING, grouped) from I jscpd pass4/FIXed lanes; dev baseline still 3777 with pass-4 lanes E+F worktree-only at merge time. Precondition SHAs f63ada245/bb182a911 are the committed-not-landed pass-4 lanes E/F. Sources: .tmp/intercom/FOLLOWUPS-intercom-1216.md (jscpd pass4/FIXed lanes), .tmp/intercom/FOLLOWUPS-hier-1216.md S0 and S6.

**Acceptance Criteria:**

- [ ] Pass-4 lanes E/F landed and combined count re-measured before pass-5 work starts (precondition: f63ada245/bb182a911)
- [ ] crafting/recipes cluster deduplicated (8 clones)
- [ ] harness/queue cluster deduplicated (8 clones)
- [ ] story-items/handlers cluster deduplicated (8 clones)
- [ ] personas/handlers cluster deduplicated (8 clones)
- [ ] character-emotion-avatars cluster deduplicated (10 clones)
- [ ] fractal-locations cluster deduplicated (9 clones)
- [ ] vn-choices/questions cluster deduplicated (8 clones)
- [ ] tui/harness escalations/pending cluster deduplicated (5 clones)
- [ ] assets controller cluster deduplicated (11 clones)

git issue: 7ee517c

- [ ] ollama/openai cores cluster deduplicated (11 clones)
- [ ] ACP/MCP stdio residue cluster deduplicated (4 clones)
- [ ] ivss/authoring residue cluster deduplicated (10 clones)
- [ ] plugin-dynamic residue cluster deduplicated (4 clones)
- [ ] timelines residue cluster deduplicated (7 clones)
- [ ] invites/world-invites cluster deduplicated (3 clones)
- [ ] blender/python bridges cluster deduplicated (7 clones)
- [ ] polls residue cluster deduplicated (3 clones)
- [ ] jscpd ratchet baseline updated only downward as clusters land; no baseline raise without recorded justification
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
