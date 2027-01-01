<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Work credentials

Per-user credentials for giwt/assistant-harness work (GPG key id, passphrase reference, author identity, co-authors).

Resolution order: explicit per-user creds file → config-declared path/dir (`workCredentials`/`credentials`/`harness.workCredentials`) → ambient git config (legacy, deprecated).

- Real creds files are gitignored (`*.creds.json`, `.loop-lore/creds/`, `configs/*credentials*.json` except `*.example.json`).
- Creds files must be mode `0600`.
- Admin principals may read an admin-scoped entry or impersonate per policy; regular users read only their own; worktree principals inherit the owning user's creds unless overridden.
- Secrets never go in config — config holds only pointers (paths/dirs) and non-secret defaults.
- Example template: `configs/work-credentials.example.json`.
