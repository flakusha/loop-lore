// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type PaneFocus =
  | "runs"
  | "pending"
  | "queue"
  | "escalations"
  | "models"
  | "settings"
  | "ledger"
  | "reports"
  | "grading"
  | "tail"
  | "files"
  | "projects";

export const PANE_ORDER: readonly PaneFocus[] = [
  "runs",
  "pending",
  "queue",
  "escalations",
  "models",
  "settings",
  "ledger",
  "reports",
  "grading",
  "tail",
  "files",
  "projects",
];

export const PANE_LABELS: Record<PaneFocus, string> = {
  runs: "Runs",
  pending: "Pending requests",
  queue: "Turn queue",
  escalations: "Escalations",
  models: "Models",
  settings: "Harness settings",
  ledger: "Ledger",
  reports: "Reports",
  grading: "Grading",
  tail: "Tail",
  files: "Sandbox files",
  projects: "Projects",
};

export const PANE_HINTS: Record<PaneFocus, string> = {
  runs: "[Enter] detail  [f] files  [/] filters  [Tab] next  [Esc] close",
  pending: "[a] approve  [d] deny  [Tab] next",
  queue: "[n] enqueue  [x] cancel  [p] bump  [P] exact  [/] filter  [Tab]",
  escalations: "[a] approve  [d] deny  [Tab] next",
  models: "[Tab] next",
  settings:
    "[e] enable  [r] repo  [space] ack  [n] nonprog  [[]/[]] use  [a] add  [E] edit  [d] delete  [t] profile  [m] metrics  [s] save  [Tab] next",
  ledger: "[Tab] next",
  reports: "[n] next  [p] prev  [f] source  [c] category  [Tab] next",
  grading: "[Tab] next",
  tail: "[Tab] next",
  files: "[Enter] open  [Backspace] up  [Tab] next",
  projects: "[r] revoke  [j/k] move  [Tab] next",
};
