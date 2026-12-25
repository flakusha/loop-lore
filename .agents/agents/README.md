<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# `.agents/agents/` — Agent Definition Standard

One markdown file per reusable agent persona. The runtime schema is enforced by
`src/agents/skills/schema.ts`; invalid definitions are reported as findings and
never loaded.

## Frontmatter

```yaml
---
name: code-reviewer
description: Use when reviewing a diff for correctness and maintainability.
model: balanced
skills: [code-practices, loop-lore-tasks]
---
```

| Field         | Required | Rule                                             |
| ------------- | -------- | ------------------------------------------------ |
| `name`        | Yes      | Lowercase-hyphenated, unique in this directory   |
| `description` | Yes      | What the agent is for                            |
| `model`       | No       | Advisory model hint; never a tool grant          |
| `skills`      | No       | Names of existing `SKILL.md` skills to reference |

`tools` and `routes` (at any nesting depth) are **forbidden**: an agent can
only reference skills authored elsewhere. Unknown or quarantined skills are
never executable; quarantined skills must be acknowledged explicitly by their
`source:name` key before a tool may load them.

## Body

Plain markdown instructions after the closing `---`. The body is inert prompt
text; it cannot register code, routes or tools.
