#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// --instance must apply before any config module freezes DATA_DIR at import.
import "../src/config/instance-flag";
import { randomUUID, } from "node:crypto";
import { readFileSync, } from "node:fs";
import { readSessionToken, } from "../src/auth/session-token";
import { addByokKey, deleteByokKey, listByokKeys, } from "../src/cli/byok";
import { runHarnessDoctor, } from "../src/cli/harness-doctor";
import { formatHarnessHuman, type HarnessHumanKind, } from "../src/cli/harness-format";
import {
  headlessAssetLink,
  headlessAssetUpload,
  headlessCharacterCreate,
  headlessCharacterImport,
  headlessChatCreate,
  headlessChatHistory,
  headlessChatList,
  headlessChatSend,
  headlessGenerate,
  type HeadlessGenerateBody,
  headlessGenerateStream,
  type HeadlessResult,
} from "../src/cli/headless";
import { login, logout, promptPassword, whoami, } from "../src/cli/login";
import { backupInstanceState, restoreStateBackup, } from "../src/cli/state";
import { loadConfig, } from "../src/config/load";
import { setEffectiveServerBind, } from "../src/config/state-dir";
import { createLogger, setGlobalLogger, } from "../src/logger";
import { createTUIApp, } from "../src/tui/app";
import { jsonStringifyOr, safeJsonParse, } from "../src/utils";
import { parseExpiryMs, } from "../src/utils/date";
import { configureSymbols, } from "../src/utils/symbols";

import "../src/config/feature-flag";

import {
  argument,
  command,
  constant,
  flag,
  multiple,
  object,
  option,
  optional,
  or,
  runScript,
  string,
  withDefault,
} from "../src/cli/parser";
import type { InferValue, } from "../src/cli/parser";

import { ensureLocalServer, LocalServerStartError, } from "../src/cli/server-autostart";

import { collectDoctorChecks, runDoctorReport, } from "../src/cli/doctor";
import { initParser, runInit, } from "../src/cli/init";
import { getDatabase, } from "../src/db";

import { adminHealth, adminStats, adminUsers, adminWatchdog, } from "../src/cli/admin";
import {
  cancelHarnessTurn,
  cancelQueueTurn,
  decideEscalation,
  decideHarnessPermission,
  enqueueHarnessTurn,
  harnessCheckReport,
  harnessEscalations,
  harnessModels,
  harnessPermissions,
  harnessQueue,
  harnessReportPost,
  harnessReports,
  harnessRun,
  harnessRuns,
  harnessSettingsGet,
  harnessSettingsSet,
  harnessStats,
  harnessUsage,
  interruptQueueTurn,
  reprioritiseQueueTurn,
} from "../src/cli/harness";
import { harnessRunFile, harnessRunFiles, } from "../src/cli/harness-files";
import {
  harnessNonprogrammingAck,
  harnessProfileAdd,
  harnessProfileDelete,
  harnessProfileEdit,
} from "../src/cli/harness-profiles";
import {
  harnessProject,
  harnessProjectDelete,
  harnessProjectEnrol,
  harnessProjectHeartbeat,
  harnessProjectInstances,
  harnessProjects,
  harnessProjectWorktree,
  harnessProjectWorktrees,
} from "../src/cli/harness-projects";
import { harnessStream, } from "../src/cli/harness-stream";
import {
  harnessLedger,
  harnessMetrics,
  harnessUsageAggregate,
} from "../src/cli/harness-telemetry";
import {
  harnessTranscriptExport,
  harnessTranscriptImport,
  harnessTranscriptImportGet,
  harnessTranscriptPreview,
  harnessTranscriptSearch,
  harnessTranscriptSessions,
  harnessTranscriptSources,
  writeTranscriptExportOutput,
} from "../src/cli/harness-transcripts";

import {
  formatHarnessScratchHuman,
  harnessScratchClaim,
  type HarnessScratchHumanKind,
  harnessScratchList,
  harnessScratchPrune,
  harnessScratchRelease,
} from "../src/cli/harness-scratch";

import type { CheckDigest, } from "../src/check/digest";
import { formatCheckDigestText, } from "../src/check/digest-format";

import {
  formatWorktreePreflightHuman,
  formatWorktreeStatusHuman,
  harnessWorktreePreflight,
  harnessWorktreeStatus,
} from "../src/cli/harness-client";

const packageJson = safeJsonParse<{ version: string }>(
  readFileSync(new URL("../package.json", import.meta.url,), "utf8",),
);

if (!packageJson.ok) { throw new Error("could not read package.json version",); }
const VERSION = packageJson.value.version;

const DESCRIPTION = `Subcommands: chat, generate, assets, characters, login, logout, whoami,
byok, admin, harness, init, doctor, uninstall, backends, state, claim-solo, help. Run <command> --help for its flags and defaults.

Defaults: chat create --name untitled; chat history --page 1 --page-size 20;
generate mints an idempotency key when --idempotency-key is absent.
--instance and --feature are applied from argv at import time, before config
loads; they win over LOOP_LORE_INSTANCE and FEATURES_PROFILE respectively.

TUI (no subcommand):
  F1            Chat picker
  F2            Toggle asset sidebar
  F3            Toggle harness panel
  F5            Reload / re-render
  F6            Models overlay
  F7            Settings overlay
  F8            Read-only admin dashboard
  ?             Show the full key map
  Ctrl+L        Clear screen
  Esc / q       Dismiss the active overlay first; quit when none is open

Operator:
  bun run init / bun run doctor   First-run setup and diagnostics (no lolo subcommand)

Environment:
  LOOP_LORE_API_BASE_URL   API base URL (default: http://localhost:3000)
  LOOP_LORE_INSTANCE       State instance dir name
  FEATURES_PROFILE         Capability profile
`;

const EXAMPLES = `lolo
lolo chat create --name N
lolo chat send <chatId> -m TEXT [--idempotency-key K] [--asset <assetId>]...
lolo chat history <chatId> [--page N] [--page-size N]
lolo generate --chat-id C --parent P --actor A [--prompt P] [--idempotency-key K]
lolo generate --chat-id C --parent P --actor A --provider P --model M [--temperature T] [--max-tokens N] [--stream]
lolo assets upload <file> [--alt-text T]
lolo assets link <assetId> --chat <chatId>
lolo characters create --display-name N [--description D] [--personality P] [--appearance A] [--scenario S] [--system-prompt S] [--avatar <assetId]>
lolo characters import <card.png|json|charx>
lolo login --username U [--password P]
lolo logout
lolo whoami
lolo byok list | byok add --provider P --key K | byok delete --provider P
lolo uninstall [--purge] [--keep-data] [--backup-first] [--dry-run]
lolo backends [--strict]
lolo state backup
lolo state restore <backup-dir> [--instance NAME] [--force]
lolo claim-solo --username U --password-env ENV [--user-id ID] [--wipe-provider-keys] [--dry-run]
lolo init [--force] [--with-vendor]
lolo doctor [--json]
lolo admin health | stats | watchdog | users [--json]
lolo harness runs | run <runId> | files <runId> | file <runId> --path P | stats | usage [aggregate] | ledger | metrics | permissions | queue | escalations [--json]
lolo harness doctor [--json]
lolo harness check report [--latest] [--run-id ID] [--worktree ID] [--json]
lolo harness queue cancel <id> --yes | escalations approve|deny <id> --yes [--json]
lolo harness scratch claim --purpose P [--json] | list | release <runId> | prune [--yes] [--json]
lolo harness worktrees [--worktree ID] [--json]
lolo harness worktrees preflight [--worktree ID | --branch B] [--action A] [--base R] [--json]
lolo help [command]
`;

/** Per-command usage, also composed into the top-level help text. */
const USAGE: Record<string, string> = {
  chat: [
    "  Manage chats and messages.",
    "  chat create --name N [--json]",
    "  chat send <chatId> -m TEXT [--idempotency-key K] [--asset <assetId>...] [--json]",
    "  chat history <chatId> [--page N] [--page-size N] [--json]",
    "  chat list [--page N] [--page-size N] [--json]",
  ].join("\n",),
  generate: `  Run one generation turn.
  generate --chat-id C --parent P --actor A [--prompt P] [--idempotency-key K]
             [--provider P] [--model M] [--temperature T] [--max-tokens N] [--stream] [--json]`,
  assets: [
    "  Upload and link assets.",
    "  assets upload <file> [--alt-text T] [--json]",
    "  assets link <assetId> --chat <chatId> [--json]",
  ].join("\n",),
  characters: [
    "  Create or import characters.",
    "  characters create --display-name N [--description D] [--personality P]",
    "                    [--appearance A] [--scenario S] [--system-prompt S]",
    "                    [--avatar <assetId>] [--json]",
    "  characters import <card.png|json|charx> [--json]",
  ].join("\n",),
  login:
    "  login --username U [--password P] [--json]   Sign in and store the token (prompted when password is omitted)",
  logout: "  logout [--json]                              Forget the stored token",
  whoami: "  whoami [--json]                              Show the authenticated user",
  byok: [
    "  byok list [--json]                           List stored BYO providers",
    "  byok add --provider P [--key K] [--json]     Store a BYO API key (prompted when key is omitted)",
    "  byok delete --provider P [--json]            Delete a stored BYO API key",
  ].join("\n",),
  uninstall: "  uninstall [--purge] [--keep-data] [--backup-first] [--dry-run]   Print the uninstall plan (no changes)",
  backends: "  backends [--json] [--strict]                 Check backend availability",
  init: "  init [--force] [--with-vendor]                  Promote first-boot config (local, no server)",
  doctor: "  doctor [--json]                                Print startup checks (local, no server)",
  admin: [
    "  Read-only admin dashboard data.",
    "  admin health [--json]                       Public health probe",
    "  admin stats [--json]                        Admin overview counts",
    "  admin watchdog [--limit N] [--json]          Watchdog event tail",
    "  admin users [--page N] [--page-size N] [--q Q]",
    "              [--role R] [--status S] [--json] Paginated user list",
  ].join("\n",),
  harness: [
    "  Inspect harness runs and act on its queue.",
    "  harness doctor [--json]                       Read-only readiness probes (no mutations)",
    "  harness runs [--limit N] [--task-type T] [--result R] [--turn-id ID] [--model M] [--profile P] [--json]",
    "  harness run <runId> [--json]",
    "  harness files <runId> [--path P] [--json]",
    "  harness file <runId> --path P [--json]",
    "  harness stats | usage [aggregate] | permissions | models [--json]",
    "  harness ledger | metrics [--json]",
    "  harness queue [--batch-id B] [--limit N] [--status S] [--json]",
    "  harness queue enqueue --profile P --prompt TEXT --chat-id C --actor-id A",
    "          [--model M] [--tier T] [--batch-id B] [--priority N] [--turn-key K] [--persona-id P]",
    "          [--deadline ISO] [--worktree-ref R] --yes [--json]",
    "  harness queue priority <id> --priority N --yes [--json]",
    "  harness queue interrupt <id> [--reason TEXT] --yes [--json]",
    "  harness queue cancel <id> --yes [--json]",
    "  harness stream [--max-frames N] [--timeout MS] [--json]",
    "  harness worktrees [--worktree ID] [--json]",
    "  harness worktrees preflight [--worktree ID | --branch B] [--action finalize|commit|check|spawn] [--base R] [--json]",
    "  harness turn cancel <turnId> [--chat-id C] [--reason TEXT] [--source TEXT] [--detail TEXT] --yes [--json]",
    "  harness settings get [--refresh] [--json]",
    "  harness settings set [--enabled true|false] [--repo-access-enabled true|false] [--body JSON] --yes [--json]",
    "  harness settings profiles add --name N [--changes JSON] --yes [--json]",
    "  harness settings profiles edit <name> [--changes JSON] --yes [--json]",
    "  harness settings profiles delete <name> --yes [--json]",
    "  harness settings nonprogramming-ack --profile P --use U --acknowledged true|false --yes [--json]",
    "  harness reports list [--limit N] [--offset N] [--source S] [--category C] [--tool T] [--dedupe-key K] [--json]",
    "  harness reports post [--body JSON] [--source S] [--category C] [--tool T] [--detail D] [--attempt N] [--max-attempts N] [--duration-ms N] [--profile P] [--branch B] [--git-sha SHA] [--dedupe-key K] --yes [--json]",
    "  harness check report [--latest] [--run-id ID] [--worktree ID] [--json]",
    "  harness escalations [--json]",
    "  harness escalations approve|deny <id> --yes [--json]",
    "  harness permissions approve|deny <id> --yes [--json]",
    "  harness projects list [--json]",
    "  harness projects show <projectId> [--json]",
    "  harness projects worktrees <projectId> [--json]",
    "  harness projects worktree <projectId> <ref> [--json]",
    "  harness projects enrol <projectId> --instance-id ID [--caps CAP]... --yes [--json]",
    "  harness projects heartbeat <projectId> --instance-id ID --yes [--json]",
    "  harness projects delete <projectId> --instance-id ID --yes [--json]",
    "  harness projects instances <projectId> [--json]",
    "  harness transcripts sources [--json]",
    "  harness transcripts sessions --source S [--limit N] [--cursor C] [--json]",
    "  harness transcripts preview --source S --locator L [--session-id ID] [--json]",
    "  harness transcripts import --source S --locator L [--session-id ID] --yes [--json]",
    "  harness transcripts imports <id> [--json]",
    "  harness transcripts search --query Q [--source S] [--session-id ID] [--scope sources|imported|all] [--limit N] [--case-sensitive] [--json]",
    "  harness transcripts export --source S [--locator L | --session-id ID] [--format jsonl|markdown] [--include-children] [--out FILE --yes] [--json]",
    "        export --out FILE requires --yes to confirm; without --out, normalized content is written to stdout",
    "  harness scratch claim [--purpose P] [--owner O] [--ttl-ms MS] [--keep] [--run-id ID] [--repo-root DIR] [--json]",
    "  harness scratch list [--repo-root DIR] [--json]",
    "  harness scratch release <runId> [--repo-root DIR] [--json]",
    "  harness scratch prune [--yes] [--recent-ms MS] [--repo-root DIR] [--json]",
  ].join("\n",),
  state: [
    "  Snapshot and restore instance state dirs (local, no server).",
    "  state backup [--json]",
    "  state restore <backup> [--force] [--instance NAME] [--json]",
    "        <backup>: absolute path or a name under <stateRoot>/backups/",
  ].join("\n",),
  "claim-solo": [
    "  Claim the solo/demo user in place (local, no server; explicit operator action).",
    "  claim-solo --username U [--password-env ENV] [--display-name N] [--role R]",
    "             [--user-id ID] [--wipe-provider-keys] [--dry-run] [--json]",
    "        Reads password from --password-env or TTY prompt (never printed).",
    "        Revokes DB sessions. Encrypted BYO provider keys are preserved unless",
    "        --wipe-provider-keys is passed (opt-in, destructive; never under --dry-run).",
    "        No data move; no --force.",
  ].join("\n",),
  help: "  help [command]                              Show this help text (or one command usage)",
};

const HELP_TEXT = `lolo — Loop Lore CLI (headless subcommands + TUI)

Usage: lolo [options] [command]

Commands:
${Object.values(USAGE,).join("\n",)}

Options:
  -h, --help       Show this help text (or per-command usage) and exit
  -v, --version    Print the lolo version and exit
  --instance NAME  State instance dir ($STATE_ROOT/<name>/; default: LOOP_LORE_INSTANCE or port-derived)
  --token TOKEN    Bearer token for headless calls; "-" reads stdin
                   (default: LOOP_LORE_TOKEN, then the stored session token)
  --json           Print a parseable { data } / { error } envelope
  --no-autostart  Do not start a local server (also: LOOP_LORE_NO_AUTOSTART=1)

TUI (no subcommand):
  F1            Chat picker
  F2            Toggle asset sidebar
  F3            Toggle harness panel
  F5            Reload / re-render
  F6            Models overlay
  F7            Settings overlay
  F8            Read-only admin dashboard
  ?             Show the full key map
  Ctrl+L        Clear screen
  Esc / q       Dismiss the active overlay first; quit when none is open

Operator:
  bun run init / bun run doctor   First-run setup and diagnostics (also: lolo init / lolo doctor)

Secrets:
  Omit --password / --key to enter the secret at the prompt; argv secrets are
  visible to other processes on this host.

Environment:
  LOOP_LORE_API_BASE_URL   API base URL (default: http://localhost:3000)
  LOOP_LORE_TOKEN          Bearer token for headless calls
  LOOP_LORE_NO_AUTOSTART=1 Disable local server autostart
`;

const loloParser = object({
  json: withDefault(flag("--json",), false,),
  token: optional(option("--token", string(),),),
  feature: withDefault(multiple(option("--feature", string(),),), [],),
  // Nested or(): optique caps or() at 15 alternatives; the state command
  // pushed this union to 16 (dev sits exactly at the limit without it).
  instance: optional(option("--instance", string(),),),
  command: or(
    or(
      command(
        "chat",
        object({
          action: constant("chat",),
          sub: or(
            command(
              "create",
              object({
                action: constant("create",),
                name: withDefault(option("--name", "-n", string(),), "untitled",),
              },),
            ),
            command(
              "send",
              object({
                action: constant("send",),
                chatId: argument(string(),),
                message: option("-m", "--message", string(),),
                idempotencyKey: optional(option("--idempotency-key", string(),),),
                assets: withDefault(multiple(option("--asset", string(),),), [],),
              },),
            ),
            command(
              "history",
              object({
                action: constant("history",),
                chatId: argument(string(),),
                page: withDefault(option("--page", string(),), "1",),
                pageSize: withDefault(option("--page-size", string(),), "20",),
              },),
            ),
            command(
              "list",
              object({
                action: constant("list",),
                page: withDefault(option("--page", string(),), "1",),
                pageSize: withDefault(option("--page-size", string(),), "20",),
              },),
            ),
          ),
        },),
      ),
      command(
        "generate",
        object({
          action: constant("generate",),
          chatId: option("--chat-id", string(),),
          parent: option("--parent", string(),),
          actor: option("--actor", string(),),
          stream: withDefault(flag("--stream",), false,),
          prompt: optional(option("--prompt", "-p", string(),),),
          idempotencyKey: optional(option("--idempotency-key", string(),),),
          provider: optional(option("--provider", string(),),),
          model: optional(option("--model", string(),),),
          temperature: optional(option("--temperature", string(),),),
          maxTokens: optional(option("--max-tokens", string(),),),
        },),
      ),
      command(
        "assets",
        object({
          action: constant("assets",),
          sub: or(
            command(
              "upload",
              object({
                action: constant("upload",),
                file: argument(string(),),
                altText: optional(option("--alt-text", string(),),),
              },),
            ),
            command(
              "link",
              object({
                action: constant("link",),
                assetId: argument(string(),),
                chatId: option("--chat", string(),),
              },),
            ),
          ),
        },),
      ),
      command(
        "characters",
        object({
          action: constant("characters",),
          sub: or(
            command(
              "create",
              object({
                action: constant("create",),
                displayName: option("--display-name", string(),),
                description: optional(option("--description", string(),),),
                personality: optional(option("--personality", string(),),),
                appearance: optional(option("--appearance", string(),),),
                scenario: optional(option("--scenario", string(),),),
                systemPrompt: optional(option("--system-prompt", string(),),),
                avatar: optional(option("--avatar", string(),),),
              },),
            ),
            command(
              "import",
              object({
                action: constant("import",),
                file: argument(string(),),
              },),
            ),
          ),
        },),
      ),
      command(
        "login",
        object({
          action: constant("login",),
          username: option("-u", "--username", string(),),
          password: optional(option("-p", "--password", string(),),),
        },),
      ),
      command("logout", object({ action: constant("logout",), },),),
      command("whoami", object({ action: constant("whoami",), },),),
      command(
        "byok",
        object({
          action: constant("byok",),
          sub: optional(or(
            command("list", object({ action: constant("list",), },),),
            command(
              "add",
              object({
                action: constant("add",),
                provider: option("--provider", string(),),
                key: optional(option("--key", string(),),),
              },),
            ),
            command(
              "delete",
              object({
                action: constant("delete",),
                provider: option("--provider", string(),),
              },),
            ),
          ),),
        },),
      ),
      command(
        "uninstall",
        object({
          action: constant("uninstall",),
          purge: withDefault(flag("--purge",), false,),
          keepData: withDefault(flag("--keep-data",), false,),
          backupFirst: withDefault(flag("--backup-first",), false,),
          dryRun: withDefault(flag("--dry-run",), false,),
        },),
      ),
      command(
        "backends",
        object({
          action: constant("backends",),
          strict: withDefault(flag("--strict",), false,),
        },),
      ),
      command(
        "init",
        object({
          action: constant("init",),
          options: initParser,
        },),
      ),
      command("doctor", object({ action: constant("doctor",), },),),
      command(
        "admin",
        object({
          action: constant("admin",),
          sub: or(
            command("health", object({ action: constant("health",), },),),
            command("stats", object({ action: constant("stats",), },),),
            command(
              "watchdog",
              object({
                action: constant("watchdog",),
                limit: optional(option("--limit", string(),),),
              },),
            ),
            command(
              "users",
              object({
                action: constant("users",),
                page: optional(option("--page", string(),),),
                pageSize: optional(option("--page-size", string(),),),
                q: optional(option("--q", string(),),),
                role: optional(option("--role", string(),),),
                status: optional(option("--status", string(),),),
              },),
            ),
          ),
        },),
      ),
      command(
        "harness",
        object({
          action: constant("harness",),
          sub: or(
            or(
              command(
                "runs",
                object({
                  action: constant("runs",),
                  limit: optional(option("--limit", string(),),),
                  taskType: optional(option("--task-type", string(),),),
                  result: optional(option("--result", string(),),),
                  turnId: optional(option("--turn-id", string(),),),
                  model: optional(option("--model", string(),),),
                  profile: optional(option("--profile", string(),),),
                },),
              ),
              command(
                "run",
                object({ action: constant("run",), runId: argument(string(),), },),
              ),
              command(
                "files",
                object({
                  action: constant("files",),
                  runId: argument(string(),),
                  path: optional(option("--path", string(),),),
                },),
              ),
              command(
                "file",
                object({
                  action: constant("file",),
                  runId: argument(string(),),
                  path: option("--path", string(),),
                },),
              ),
              command("stats", object({ action: constant("stats",), },),),
              command(
                "usage",
                object({
                  action: constant("usage",),
                  sub: optional(or(
                    command("aggregate", object({ action: constant("aggregate",), },),),
                  ),),
                },),
              ),
              command("ledger", object({ action: constant("ledger",), },),),
              command("metrics", object({ action: constant("metrics",), },),),
              command(
                "permissions",
                object({
                  action: constant("permissions",),
                  sub: optional(or(
                    command(
                      "approve",
                      object({
                        action: constant("approve",),
                        id: argument(string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "deny",
                      object({
                        action: constant("deny",),
                        id: argument(string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),),
                },),
              ),
              command("models", object({ action: constant("models",), },),),
              command(
                "queue",
                object({
                  action: constant("queue",),
                  batchId: optional(option("--batch-id", string(),),),
                  limit: optional(option("--limit", string(),),),
                  status: optional(option("--status", string(),),),
                  sub: optional(or(
                    command(
                      "enqueue",
                      object({
                        action: constant("enqueue",),
                        profile: option("--profile", string(),),
                        prompt: option("--prompt", string(),),
                        chatId: option("--chat-id", string(),),
                        actorId: option("--actor-id", string(),),
                        model: optional(option("--model", string(),),),
                        tier: optional(option("--tier", string(),),),
                        priority: optional(option("--priority", string(),),),
                        turnKey: optional(option("--turn-key", string(),),),
                        personaId: optional(option("--persona-id", string(),),),
                        deadline: optional(option("--deadline", string(),),),
                        worktreeRef: optional(option("--worktree-ref", string(),),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "priority",
                      object({
                        action: constant("priority",),
                        id: argument(string(),),
                        priority: option("--priority", string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "interrupt",
                      object({
                        action: constant("interrupt",),
                        id: argument(string(),),
                        reason: optional(option("--reason", string(),),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "cancel",
                      object({
                        action: constant("cancel",),
                        id: argument(string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),),
                },),
              ),
              command(
                "turn",
                object({
                  action: constant("turn",),
                  sub: or(
                    command(
                      "cancel",
                      object({
                        action: constant("cancel",),
                        id: argument(string(),),
                        chatId: optional(option("--chat-id", string(),),),
                        reason: optional(option("--reason", string(),),),
                        source: optional(option("--source", string(),),),
                        detail: optional(option("--detail", string(),),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),
                },),
              ),
              command(
                "settings",
                object({
                  action: constant("settings",),
                  sub: or(
                    command(
                      "get",
                      object({
                        action: constant("get",),
                        refresh: withDefault(flag("--refresh",), false,),
                      },),
                    ),
                    command(
                      "set",
                      object({
                        action: constant("set",),
                        enabled: optional(option("--enabled", string(),),),
                        repoAccessEnabled: optional(option("--repo-access-enabled", string(),),),
                        body: optional(option("--body", string(),),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "profiles",
                      object({
                        action: constant("profiles",),
                        sub: or(
                          command(
                            "add",
                            object({
                              action: constant("add",),
                              name: option("--name", string(),),
                              changes: optional(option("--changes", string(),),),
                              yes: withDefault(flag("--yes",), false,),
                            },),
                          ),
                          command(
                            "edit",
                            object({
                              action: constant("edit",),
                              name: argument(string(),),
                              changes: optional(option("--changes", string(),),),
                              yes: withDefault(flag("--yes",), false,),
                            },),
                          ),
                          command(
                            "delete",
                            object({
                              action: constant("delete",),
                              name: argument(string(),),
                              yes: withDefault(flag("--yes",), false,),
                            },),
                          ),
                        ),
                      },),
                    ),
                    command(
                      "nonprogramming-ack",
                      object({
                        action: constant("nonprogramming-ack",),
                        profile: option("--profile", string(),),
                        use: option("--use", string(),),
                        acknowledged: option("--acknowledged", string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),
                },),
              ),
              command(
                "reports",
                object({
                  action: constant("reports",),
                  sub: or(
                    command(
                      "list",
                      object({
                        action: constant("list",),
                        limit: optional(option("--limit", string(),),),
                        offset: optional(option("--offset", string(),),),
                        source: optional(option("--source", string(),),),
                        category: optional(option("--category", string(),),),
                        tool: optional(option("--tool", string(),),),
                        dedupeKey: optional(option("--dedupe-key", string(),),),
                      },),
                    ),
                    command(
                      "post",
                      object({
                        action: constant("post",),
                        body: optional(option("--body", string(),),),
                        source: optional(option("--source", string(),),),
                        category: optional(option("--category", string(),),),
                        tool: optional(option("--tool", string(),),),
                        detail: optional(option("--detail", string(),),),
                        attempt: optional(option("--attempt", string(),),),
                        maxAttempts: optional(option("--max-attempts", string(),),),
                        durationMs: optional(option("--duration-ms", string(),),),
                        profile: optional(option("--profile", string(),),),
                        branch: optional(option("--branch", string(),),),
                        gitSha: optional(option("--git-sha", string(),),),
                        dedupeKey: optional(option("--dedupe-key", string(),),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),
                },),
              ),
              command(
                "escalations",
                object({
                  action: constant("escalations",),
                  sub: optional(or(
                    command(
                      "approve",
                      object({
                        action: constant("approve",),
                        id: argument(string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                    command(
                      "deny",
                      object({
                        action: constant("deny",),
                        id: argument(string(),),
                        yes: withDefault(flag("--yes",), false,),
                      },),
                    ),
                  ),),
                },),
              ),
            ),
            command(
              "check",
              object({
                action: constant("check",),
                sub: or(
                  command(
                    "report",
                    object({
                      action: constant("report",),
                      latest: withDefault(flag("--latest",), false,),
                      runId: optional(option("--run-id", string(),),),
                      worktree: optional(option("--worktree", string(),),),
                    },),
                  ),
                ),
              },),
            ),
            command(
              "projects",
              object({
                action: constant("projects",),
                sub: or(
                  command("list", object({ action: constant("list",), },),),
                  command(
                    "show",
                    object({ action: constant("show",), projectId: argument(string(),), },),
                  ),
                  command(
                    "worktrees",
                    object({ action: constant("worktrees",), projectId: argument(string(),), },),
                  ),
                  command(
                    "worktree",
                    object({
                      action: constant("worktree",),
                      projectId: argument(string(),),
                      ref: argument(string(),),
                    },),
                  ),
                  command(
                    "enrol",
                    object({
                      action: constant("enrol",),
                      projectId: argument(string(),),
                      instanceId: option("--instance-id", string(),),
                      caps: withDefault(multiple(option("--caps", string(),),), [],),
                      yes: withDefault(flag("--yes",), false,),
                    },),
                  ),
                  command(
                    "heartbeat",
                    object({
                      action: constant("heartbeat",),
                      projectId: argument(string(),),
                      instanceId: option("--instance-id", string(),),
                      yes: withDefault(flag("--yes",), false,),
                    },),
                  ),
                  command(
                    "delete",
                    object({
                      action: constant("delete",),
                      projectId: argument(string(),),
                      instanceId: option("--instance-id", string(),),
                      yes: withDefault(flag("--yes",), false,),
                    },),
                  ),
                  command(
                    "instances",
                    object({ action: constant("instances",), projectId: argument(string(),), },),
                  ),
                ),
              },),
            ),
            command(
              "transcripts",
              object({
                action: constant("transcripts",),
                sub: or(
                  command("sources", object({ action: constant("sources",), },),),
                  command(
                    "sessions",
                    object({
                      action: constant("sessions",),
                      source: option("--source", string(),),
                      limit: optional(option("--limit", string(),),),
                      cursor: optional(option("--cursor", string(),),),
                    },),
                  ),
                  command(
                    "preview",
                    object({
                      action: constant("preview",),
                      source: option("--source", string(),),
                      locator: option("--locator", string(),),
                      sessionId: optional(option("--session-id", string(),),),
                    },),
                  ),
                  command(
                    "import",
                    object({
                      action: constant("import",),
                      source: option("--source", string(),),
                      locator: option("--locator", string(),),
                      sessionId: optional(option("--session-id", string(),),),
                      yes: withDefault(flag("--yes",), false,),
                    },),
                  ),
                  command(
                    "imports",
                    object({
                      action: constant("imports",),
                      id: argument(string(),),
                    },),
                  ),
                  command(
                    "search",
                    object({
                      action: constant("search",),
                      query: option("--query", string(),),
                      source: optional(option("--source", string(),),),
                      sessionId: optional(option("--session-id", string(),),),
                      scope: optional(option("--scope", string(),),),
                      limit: optional(option("--limit", string(),),),
                      caseSensitive: withDefault(flag("--case-sensitive",), false,),
                    },),
                  ),
                  command(
                    "export",
                    object({
                      action: constant("export",),
                      source: option("--source", string(),),
                      locator: optional(option("--locator", string(),),),
                      sessionId: optional(option("--session-id", string(),),),
                      format: optional(option("--format", string(),),),
                      includeChildren: withDefault(flag("--include-children",), false,),
                      out: optional(option("--out", string(),),),
                      yes: withDefault(flag("--yes",), false,),
                    },),
                  ),
                ),
              },),
            ),
            command(
              "worktrees",
              object({
                action: constant("worktrees",),
                worktree: optional(option("--worktree", string(),),),
                sub: optional(or(
                  command(
                    "preflight",
                    object({
                      action: constant("preflight",),
                      branch: optional(option("--branch", string(),),),
                      base: optional(option("--base", string(),),),
                      targetAction: optional(option("--action", string(),),),
                    },),
                  ),
                ),),
              },),
            ),
            command(
              "stream",
              object({
                action: constant("stream",),
                maxFrames: optional(option("--max-frames", string(),),),
                timeout: optional(option("--timeout", string(),),),
              },),
            ),
            command("doctor", object({ action: constant("doctor",), },),),
            command(
              "scratch",
              object({
                action: constant("scratch",),
                sub: or(
                  command(
                    "claim",
                    object({
                      action: constant("claim",),
                      purpose: optional(option("--purpose", string(),),),
                      owner: optional(option("--owner", string(),),),
                      ttlMs: optional(option("--ttl-ms", string(),),),
                      keep: withDefault(flag("--keep",), false,),
                      runId: optional(option("--run-id", string(),),),
                      repoRoot: optional(option("--repo-root", string(),),),
                    },),
                  ),
                  command(
                    "list",
                    object({
                      action: constant("list",),
                      repoRoot: optional(option("--repo-root", string(),),),
                    },),
                  ),
                  command(
                    "release",
                    object({
                      action: constant("release",),
                      runId: argument(string(),),
                      repoRoot: optional(option("--repo-root", string(),),),
                    },),
                  ),
                  command(
                    "prune",
                    object({
                      action: constant("prune",),
                      yes: withDefault(flag("--yes",), false,),
                      recentMs: optional(option("--recent-ms", string(),),),
                      repoRoot: optional(option("--repo-root", string(),),),
                    },),
                  ),
                ),
              },),
            ),
          ),
        },),
      ),
    ),
    command(
      "state",
      object({
        action: constant("state",),
        sub: or(
          command(
            "restore",
            object({
              action: constant("restore",),
              backup: argument(string(),),
              force: withDefault(flag("--force",), false,),
            },),
          ),
          command("backup", object({ action: constant("backup",), },),),
        ),
      },),
    ),
    command(
      "help",
      object({
        action: constant("help",),
        targets: withDefault(multiple(argument(string(),),), [],),
      },),
    ),
  ),
},);

type LoloCommand = InferValue<typeof loloParser>["command"];
type ChatSub = Extract<LoloCommand, { action: "chat" }>["sub"];
type AssetsSub = Extract<LoloCommand, { action: "assets" }>["sub"];
type CharactersSub = Extract<LoloCommand, { action: "characters" }>["sub"];
type ByokSub = Extract<LoloCommand, { action: "byok" }>["sub"];
type GenerateCommand = Extract<LoloCommand, { action: "generate" }>;
type UninstallCommand = Extract<LoloCommand, { action: "uninstall" }>;
type BackendsCommand = Extract<LoloCommand, { action: "backends" }>;
type LoginCommand = Extract<LoloCommand, { action: "login" }>;
type HelpCommand = Extract<LoloCommand, { action: "help" }>;
type InitCommand = Extract<LoloCommand, { action: "init" }>;
type AdminCommand = Extract<LoloCommand, { action: "admin" }>;
type AdminSub = AdminCommand["sub"];
type HarnessCommand = Extract<LoloCommand, { action: "harness" }>;
type HarnessSub = HarnessCommand["sub"];
type HarnessScratchSub = Extract<HarnessSub, { action: "scratch" }>["sub"];
type StateCommand = Extract<LoloCommand, { action: "state" }>;
type StateSub = StateCommand["sub"];
/**
 * Resolve the bearer token: `--token -` reads stdin, `--token` argv warns,
 * then the env var, then the stored session token.
 */
function resolveToken(cliToken: string | undefined,): string | undefined {
  if (cliToken === "-") {
    const piped = readFileSync(0, "utf8",).trim();
    return piped === "" ? undefined : piped;
  }

  if (cliToken !== undefined) {
    process.stderr.write(
      "warning: --token is visible in process listings; prefer LOOP_LORE_TOKEN or --token -\n",
    );

    return cliToken;
  }

  return process.env.LOOP_LORE_TOKEN ?? readSessionToken();
}

/** Server-side provider rejections point at the command that lists configured providers. */
function providerHint(error: string,): string {
  return /unknown provider|provider .*not (found|configured)/i.test(error,)
    ? `${error} (hint: run \`lolo doctor\` to see configured providers)`
    : error;
}

function emit(
  json: boolean,
  result: HeadlessResult<unknown>,
  harnessKind?: HarnessHumanKind,
): void {
  const code = result.ok ? 0 : 1;
  if (json) {
    process.stdout.write(
      `${jsonStringifyOr(result.ok ? { data: result.data, } : { error: providerHint(result.error,), },)}\n`,
    );

    process.exitCode = code;
    return;
  }

  if (!result.ok) {
    process.stderr.write(`error: ${providerHint(result.error,)}\n`,);
    process.exitCode = 1;
    return;
  }

  const harness = harnessKind === undefined ? undefined : formatHarnessHuman(harnessKind, result.data,);
  process.stdout.write(`${harness ?? formatHuman(result.data,)}\n`,);
  process.exitCode = 0;
}

function emitWorktreeFormat(
  json: boolean,
  result: HeadlessResult<unknown>,
  format: (data: unknown,) => string,
): void {
  if (json || !result.ok) {
    emit(json, result,);
    return;
  }

  process.stdout.write(`${format(result.data,)}\n`,);
  process.exitCode = 0;
}

function formatHuman(data: unknown,): string {
  if (typeof data === "string") { return data; }
  if (data !== null && typeof data === "object" && !Array.isArray(data,)) {
    const entries = Object.entries(data as Record<string, unknown>,);
    if (entries.length > 0 && entries.every(([, v,],) => typeof v !== "object" || v === null)) {
      return entries.map(([k, v,],) => `${k}: ${String(v ?? "",)}`).join("\n",);
    }
  }

  return jsonStringifyOr(data, "null",);
}

async function runChat(
  sub: ChatSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  if (sub.action === "create") {
    return emit(json, await headlessChatCreate(sub.name, token,),);
  } else if (sub.action === "send") {
    return emit(
      json,
      await headlessChatSend(sub.chatId, sub.message, token, {
        ...(sub.idempotencyKey === undefined ? {} : { idempotencyKey: sub.idempotencyKey, }),
        ...(sub.assets.length > 0
          ? { attachments: sub.assets.map((assetId,) => ({ assetId, })), }
          : {}),
      },),
    );
  } else if (sub.action === "history") {
    return emit(
      json,
      await headlessChatHistory(
        sub.chatId,
        token,
        Number(sub.page,),
        Number(sub.pageSize,),
      ),
    );
  } else {
    return emit(json, await headlessChatList(token, Number(sub.page,), Number(sub.pageSize,),),);
  }
}

/** Shared POST body for the streaming and non-streaming generate paths. */
function buildGenerateBody(parsed: GenerateCommand,): HeadlessGenerateBody {
  return {
    chatId: parsed.chatId,
    parentMessageId: parsed.parent,
    actorId: parsed.actor,
    idempotencyKey: parsed.idempotencyKey ?? randomUUID(),
    stream: false,
    ...(parsed.prompt === undefined
      ? {}
      : { prompt: [{ role: "user" as const, content: parsed.prompt, },], }),
    ...(parsed.provider === undefined ? {} : { provider: parsed.provider, }),
    ...(parsed.model === undefined ? {} : { modelId: parsed.model, }),
    ...(parsed.temperature === undefined ? {} : { temperature: Number(parsed.temperature,), }),
    ...(parsed.maxTokens === undefined ? {} : { maxTokens: Number(parsed.maxTokens,), }),
  };
}

async function runGenerate(
  parsed: GenerateCommand,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  if (parsed.stream) {
    // Start the turn first: the SSE route only tails an existing generation
    // buffer, so tailing before any POST hung until "No active generation".
    const generation = headlessGenerate(buildGenerateBody(parsed,), token,);
    const result = await headlessGenerateStream(parsed.chatId, token,);
    const posted = await generation;
    if (!result.ok) { return emit(json, result,); }
    if (!posted.ok) { return emit(json, posted,); }
    if (json) {
      process.stdout.write(`${jsonStringifyOr({ data: result.data, },)}\n`,);
    } else {
      process.stdout.write(`${result.data.text}\n`,);
    }

    process.exitCode = 0;
    return;
  }

  return emit(json, await headlessGenerate(buildGenerateBody(parsed,), token,),);
}

async function runAssets(
  sub: AssetsSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  if (sub.action === "upload") {
    return emit(json, await headlessAssetUpload(sub.file, token, sub.altText,),);
  } else {
    return emit(json, await headlessAssetLink(sub.assetId, sub.chatId, token,),);
  }
}

async function runCharacters(
  sub: CharactersSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  if (sub.action === "create") {
    const fields: Record<string, string> = {};
    for (
      const key of [
        "description",
        "personality",
        "appearance",
        "scenario",
        "systemPrompt",
        "avatar",
      ] as const
    ) {
      const value = sub[key];
      if (value !== undefined) { fields[key === "avatar" ? "assetId" : key] = value; }
    }

    return emit(
      json,
      await headlessCharacterCreate({
        displayName: sub.displayName,
        ...fields,
      }, token,),
    );
  } else {
    return emit(json, await headlessCharacterImport(sub.file, token,),);
  }
}

async function runUninstall(parsed: UninstallCommand, json: boolean,): Promise<void> {
  const plan = [
    parsed.keepData ? "build outputs (.tmp, dist, node_modules)" : "app + build + data",
    parsed.purge ? "PURGE: data root removed" : "data preserved",
  ];

  const operatorOwned = "external binaries, ComfyUI, systemd units, Docker volumes, PATH symlinks";

  const blocker = "not implemented — see TASK-deinstallation-scenarios-clean-removal; nothing was removed";

  if (json) {
    process.stdout.write(
      jsonStringifyOr({
        data: {
          implemented: false,
          plan,
          backupFirst: parsed.backupFirst,
          dryRun: parsed.dryRun,
          operatorOwned,
          secureWipe: false,
          blockedBy: "TASK-deinstallation-scenarios-clean-removal",
        },
      },) + "\n",
    );
  } else {
    process.stdout.write(`uninstall plan: ${plan.join("; ",)}\n`,);
    process.stdout.write(`backup-first: ${parsed.backupFirst}; dry-run: ${parsed.dryRun}\n`,);
    process.stdout.write(`operator-owned leftovers (NOT deleted): ${operatorOwned}\n`,);
    process.stdout.write("no secure wipe performed; secrets may remain recoverable\n",);
  }

  process.stderr.write(`${blocker}\n`,);
  process.exitCode = 2;
}

async function runBackends(json: boolean, parsed: BackendsCommand,): Promise<void> {
  const { preflight, } = await import("../src/services/backends");
  let config: ReturnType<typeof loadConfig> | undefined;
  try {
    config = loadConfig(process.cwd(),);
  } catch {
    // A broken config must not kill the read-only report; fall back to discovery.
  }

  const start = config?.generation?.autoStart;
  const report = await preflight({
    binaryPaths: {
      "llama-server": start?.llamaCpp?.binaryPath,
      "sd-server": start?.sdCpp?.binaryPath,
      "llama-swap": start?.llamaSwap?.binaryPath,
      honkbox: start?.honkbox?.binaryPath,
    },
    urls: start?.comfyui?.baseUrl ? { comfyui: start.comfyui.baseUrl, } : undefined,
  },);

  if (json) {
    process.stdout.write(jsonStringifyOr({ backends: report, },) + "\n",);
  } else {
    for (const r of report) {
      process.stdout.write(`${r.id}: ${r.status}${r.hint ? " - " + r.hint : ""}\n`,);
    }
  }

  if (
    parsed.strict &&
    report.some((r,) => r.status === "missing" || r.status === "unreachable" || r.status === "invalid-config")
  ) {
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

async function runLogin(
  parsed: LoginCommand,
  json: boolean,
): Promise<void> {
  if (parsed.password !== undefined) {
    process.stderr.write("warning: --password is visible in process listings; omit it to use the prompt\n",);
  }

  return emit(json, await login({ username: parsed.username, password: parsed.password, },),);
}

async function runLogout(json: boolean,): Promise<void> {
  return emit(json, await logout(),);
}

async function runWhoami(json: boolean, token: string | undefined,): Promise<void> {
  return emit(json, await whoami({ token, },),);
}

async function runByok(
  sub: ByokSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  if (sub === undefined || sub.action === "list") {
    return emit(json, await listByokKeys({ token, },),);
  } else if (sub.action === "add") {
    if (sub.key !== undefined) {
      process.stderr.write("warning: --key is visible in process listings; omit it to use the prompt\n",);
    }

    const key = sub.key ?? await promptPassword();
    if (key.trim() === "") {
      process.stderr.write("error: byok add needs a non-empty API key\n",);
      process.exit(2,);
    }

    return emit(json, await addByokKey({ provider: sub.provider, key, token, },),);
  } else {
    return emit(json, await deleteByokKey({ provider: sub.provider, token, },),);
  }
}

/** Local init: reuse the shipped runner, message sink and exit-code contract. */
function runInitCommand(parsed: InitCommand, json: boolean,): void {
  try {
    const result = runInit({ directory: process.cwd(), ...parsed.options, json, },);
    if (json) {
      process.stdout.write(
        jsonStringifyOr({
          data: { code: result.code, message: result.message, filePath: result.filePath, },
        },) + "\n",
      );
    } else {
      const sink = result.code === 0 ? process.stdout : process.stderr;
      sink.write(`${result.message}\n`,);
    }

    process.exitCode = result.code;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    if (json) { process.stdout.write(jsonStringifyOr({ error: message, },) + "\n",); }
    else { process.stderr.write(`error: ${message}\n`,); }

    process.exitCode = 2;
  }
}

/** Harness doctor: read-only HTTP and local readiness probes (no server boot). */
async function runHarnessDoctorCommand(json: boolean, token: string | undefined,): Promise<void> {
  process.exitCode = await runHarnessDoctor({
    token,
    json,
    write: (text,) => {
      process.stdout.write(text,);
    },
  },);
}

/** Local doctor: reuse the shipped report renderer and exit-code contract. */
async function runDoctorCommand(json: boolean,): Promise<void> {
  try {
    const report = await collectDoctorChecks(loadConfig(process.cwd(),), getDatabase(),);
    process.exitCode = runDoctorReport({
      report,
      json,
      write: (text,) => {
        process.stdout.write(text,);
      },
    },);
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    process.exitCode = 2;
  }
}

/** Local state backup/restore: no token, API base, or server boot. */
function runStateCommand(sub: StateSub, json: boolean, instance: string | undefined,): void {
  const result = sub.action === "restore"
    ? restoreStateBackup(sub.backup, { force: sub.force, instance, },)
    : backupInstanceState(instance,);

  if (!result.ok) {
    if (json) { process.stdout.write(`${jsonStringifyOr({ error: result.error, },)}\n`,); }
    else { process.stderr.write(`error: ${result.error}\n`,); }

    process.exitCode = 1;
    return;
  }

  const human = sub.action === "restore"
    ? `Restored ${result.data.backup} -> ${result.data.target}`
    : `Backup written: ${result.data.backup}`;

  process.stdout.write(json ? `${jsonStringifyOr({ data: result.data, },)}\n` : `${human}\n`,);
  process.exitCode = 0;
}

/** Admin reads: same JSON envelope and token resolution as the other headless paths. */
async function runAdmin(
  sub: AdminSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  switch (sub.action) {
    case "health":
      return emit(json, await adminHealth({ token, },),);
    case "stats":
      return emit(json, await adminStats({ token, },),);
    case "watchdog":
      return emit(json, await adminWatchdog({ token, limit: sub.limit, },),);
    case "users":
      return emit(
        json,
        await adminUsers({
          token,
          page: sub.page,
          pageSize: sub.pageSize,
          q: sub.q,
          role: sub.role,
          status: sub.status,
        },),
      );
  }
}

function parseBooleanFlag(name: string, value: string | undefined,): boolean | undefined {
  if (value === undefined) { return undefined; }
  if (value === "true") { return true; }
  if (value === "false") { return false; }
  process.stderr.write(`error: ${name} must be true or false\n`,);
  process.exitCode = 2;
  return undefined;
}

function parseJsonBody(value: string, flagName = "--body",): Record<string, unknown> | undefined {
  const parsedResult = safeJsonParse<unknown>(value,);
  if (!parsedResult.ok) {
    process.stderr.write(`error: ${flagName} must be valid JSON\n`,);
    process.exitCode = 2;
    return undefined;
  }

  const parsed = parsedResult.value;

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed,)) {
    process.stderr.write(`error: ${flagName} must be a JSON object\n`,);
    process.exitCode = 2;
    return undefined;
  }

  return parsed as Record<string, unknown>;
}

const QUEUE_STATUSES = ["queued", "running", "completed", "failed", "cancelled",] as const;
const PREFLIGHT_ACTIONS = ["finalize", "commit", "check", "spawn",] as const;
function isIsoDateTime(value: string,): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value,) &&
    parseExpiryMs(value,) !== null;
}

/** Compact result emission for local scratch commands. */
function emitScratchResult(
  json: boolean,
  result: HeadlessResult<unknown>,
  kind: HarnessScratchHumanKind,
): void {
  if (!result.ok) {
    if (json) { process.stdout.write(`${jsonStringifyOr({ error: result.error, },)}\n`,); }
    else { process.stderr.write(`error: ${result.error}\n`,); }

    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    json
      ? `${jsonStringifyOr({ data: result.data, },)}\n`
      : `${formatHarnessScratchHuman(kind, result.data,)}\n`,
  );

  process.exitCode = 0;
}

/** Local scratch manifest/janitor commands: no token, API base, or server boot. */
function runHarnessScratch(scratch: HarnessScratchSub, json: boolean,): void {
  switch (scratch.action) {
    case "claim":
      return emitScratchResult(
        json,
        harnessScratchClaim({
          repoRoot: scratch.repoRoot,
          runId: scratch.runId,
          purpose: scratch.purpose,
          owner: scratch.owner,
          ttlMs: scratch.ttlMs,
          keep: scratch.keep,
        },),
        "claim",
      );
    case "list":
      return emitScratchResult(json, harnessScratchList({ repoRoot: scratch.repoRoot, },), "list",);
    case "release":
      return emitScratchResult(
        json,
        harnessScratchRelease({ repoRoot: scratch.repoRoot, runId: scratch.runId, },),
        "release",
      );
    case "prune":
      return emitScratchResult(
        json,
        harnessScratchPrune({
          repoRoot: scratch.repoRoot,
          yes: scratch.yes,
          recentMs: scratch.recentMs,
        },),
        "prune",
      );
  }
}

/** Harness reads plus explicitly confirmed mutations. */
async function runHarness(
  sub: HarnessSub,
  json: boolean,
  token: string | undefined,
): Promise<void> {
  switch (sub.action) {
    case "scratch":
      return runHarnessScratch(sub.sub, json,);
    case "runs":
      return emit(
        json,
        await harnessRuns({
          token,
          limit: sub.limit,
          taskType: sub.taskType,
          result: sub.result,
          turnId: sub.turnId,
          model: sub.model,
          profile: sub.profile,
        },),
        "runs",
      );
    case "run":
      return emit(json, await harnessRun({ token, runId: sub.runId, },), "run",);
    case "files":
      return emit(json, await harnessRunFiles({ token, runId: sub.runId, path: sub.path, },),);
    case "file":
      return emit(json, await harnessRunFile({ token, runId: sub.runId, path: sub.path, },),);
    case "stats":
      return emit(json, await harnessStats({ token, },), "stats",);
    case "usage": {
      if (sub.sub === undefined) {
        return emit(json, await harnessUsage({ token, },), "usage",);
      }

      return emit(json, await harnessUsageAggregate({ token, },), "usage",);
    }

    case "ledger":
      return emit(json, await harnessLedger({ token, },),);
    case "metrics":
      return emit(json, await harnessMetrics({ token, },),);
    case "permissions": {
      if (sub.sub === undefined) {
        return emit(json, await harnessPermissions({ token, },), "permissions",);
      }

      if (!sub.sub.yes) {
        process.stderr.write(`error: harness permissions ${sub.sub.action} needs --yes to confirm\n`,);
        process.exitCode = 2;
        return;
      }

      return emit(json, await decideHarnessPermission({ token, id: sub.sub.id, decision: sub.sub.action, },),);
    }

    case "models":
      return emit(json, await harnessModels({ token, },), "models",);
    case "stream": {
      const maxFrames = sub.maxFrames === undefined ? undefined : Number(sub.maxFrames,);
      if (maxFrames !== undefined && (!Number.isInteger(maxFrames,) || maxFrames < 1)) {
        process.stderr.write("error: --max-frames must be a positive integer\n",);
        process.exitCode = 2;
        return;
      }

      const timeoutMs = sub.timeout === undefined ? undefined : Number(sub.timeout,);
      if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs,) || timeoutMs < 1)) {
        process.stderr.write("error: --timeout must be a positive integer\n",);
        process.exitCode = 2;
        return;
      }

      const result = await harnessStream({
        token,
        maxFrames,
        timeoutMs,
        onFrame: (event, data,) => {
          if (json) {
            process.stdout.write(`${jsonStringifyOr({ event, data, },)}\n`,);
          } else {
            const rendered = typeof data === "string" ? data : jsonStringifyOr(data,);
            process.stdout.write(`${event}: ${rendered}\n`,);
          }
        },
      },);

      if (!result.ok) {
        if (json) {
          process.stdout.write(`${jsonStringifyOr({ error: providerHint(result.error,), },)}\n`,);
        } else {
          process.stderr.write(`error: ${providerHint(result.error,)}\n`,);
        }

        process.exitCode = 1;
        return;
      }

      process.exitCode = 0;
      return;
    }

    case "queue": {
      if (sub.sub === undefined) {
        if (sub.status !== undefined && !(QUEUE_STATUSES as readonly string[]).includes(sub.status,)) {
          process.stderr.write("error: --status must be one of queued, running, completed, failed, cancelled\n",);
          process.exitCode = 2;
          return;
        }

        return emit(
          json,
          await harnessQueue({ token, batchId: sub.batchId, limit: sub.limit, status: sub.status, },),
          "queue",
        );
      }

      if (!sub.sub.yes) {
        process.stderr.write(`error: harness queue ${sub.sub.action} needs --yes to confirm\n`,);
        process.exitCode = 2;
        return;
      }

      switch (sub.sub.action) {
        case "enqueue": {
          const priority = sub.sub.priority === undefined ? undefined : Number(sub.sub.priority,);
          if (priority !== undefined && (!Number.isInteger(priority,) || priority < 0)) {
            process.stderr.write("error: --priority must be a non-negative integer\n",);
            process.exitCode = 2;
            return;
          }

          const effort = sub.sub.tier as "low" | "medium" | "high" | "max" | undefined;
          if (effort !== undefined && !["low", "medium", "high", "max",].includes(effort,)) {
            process.stderr.write("error: --tier must be one of low, medium, high, max\n",);
            process.exitCode = 2;
            return;
          }

          if (sub.sub.deadline !== undefined && !isIsoDateTime(sub.sub.deadline,)) {
            process.stderr.write("error: --deadline must be an ISO date-time\n",);
            process.exitCode = 2;
            return;
          }

          return emit(
            json,
            await enqueueHarnessTurn({
              token,
              batchId: sub.batchId,
              turns: [{
                profile: sub.sub.profile,
                prompt: sub.sub.prompt,
                chatId: sub.sub.chatId,
                actorId: sub.sub.actorId,
                turnKey: sub.sub.turnKey,
                personaId: sub.sub.personaId,
                model: sub.sub.model,
                effort,
                priority,
                deadline: sub.sub.deadline,
                worktreeRef: sub.sub.worktreeRef,
              },],
            },),
          );
        }

        case "priority": {
          const priority = Number(sub.sub.priority,);
          if (!Number.isInteger(priority,)) {
            process.stderr.write("error: --priority must be an integer\n",);
            process.exitCode = 2;
            return;
          }

          return emit(json, await reprioritiseQueueTurn({ token, id: sub.sub.id, priority, },),);
        }

        case "interrupt":
          return emit(json, await interruptQueueTurn({ token, id: sub.sub.id, reason: sub.sub.reason, },),);
        case "cancel":
          return emit(json, await cancelQueueTurn({ token, id: sub.sub.id, },),);
      }
    }

    case "turn": {
      if (!sub.sub.yes) {
        process.stderr.write(`error: harness turn ${sub.sub.action} needs --yes to confirm\n`,);
        process.exitCode = 2;
        return;
      }

      return emit(
        json,
        await cancelHarnessTurn({
          token,
          id: sub.sub.id,
          chatId: sub.sub.chatId,
          reason: sub.sub.reason,
          source: sub.sub.source,
          detail: sub.sub.detail,
        },),
      );
    }

    case "settings": {
      switch (sub.sub.action) {
        case "get":
          return emit(json, await harnessSettingsGet({ token, refresh: sub.sub.refresh, },), "settings",);
        case "set": {
          if (!sub.sub.yes) {
            process.stderr.write("error: harness settings set needs --yes to confirm\n",);
            process.exitCode = 2;
            return;
          }

          const body = sub.sub.body === undefined ? {} : parseJsonBody(sub.sub.body,);
          if (body === undefined) { return; }
          const enabled = parseBooleanFlag("--enabled", sub.sub.enabled,);
          if (sub.sub.enabled !== undefined && enabled === undefined) { return; }
          const repoAccessEnabled = parseBooleanFlag(
            "--repo-access-enabled",
            sub.sub.repoAccessEnabled,
          );

          if (sub.sub.repoAccessEnabled !== undefined && repoAccessEnabled === undefined) {
            return;
          }

          if (enabled !== undefined) { body.enabled = enabled; }
          if (repoAccessEnabled !== undefined) { body.repoAccessEnabled = repoAccessEnabled; }
          if (Object.keys(body,).length === 0) {
            process.stderr.write("error: harness settings set needs --body or a setting flag\n",);
            process.exitCode = 2;
            return;
          }

          return emit(json, await harnessSettingsSet({ token, body, },),);
        }

        case "profiles": {
          const profiles = sub.sub.sub;
          if (!profiles.yes) {
            process.stderr.write(
              `error: harness settings profiles ${profiles.action} needs --yes to confirm\n`,
            );

            process.exitCode = 2;
            return;
          }

          if (profiles.action === "delete") {
            return emit(
              json,
              await harnessProfileDelete({ token, name: profiles.name, },),
              "settings",
            );
          }

          const changes = profiles.changes === undefined
            ? undefined
            : parseJsonBody(profiles.changes, "--changes",);

          if (profiles.changes !== undefined && changes === undefined) { return; }
          const body: Record<string, unknown> = {
            action: profiles.action,
            name: profiles.name,
          };

          if (changes !== undefined) { body.changes = changes; }
          return emit(
            json,
            profiles.action === "add"
              ? await harnessProfileAdd({ token, name: profiles.name, body, },)
              : await harnessProfileEdit({ token, name: profiles.name, body, },),
            "settings",
          );
        }

        case "nonprogramming-ack": {
          if (!sub.sub.yes) {
            process.stderr.write(
              "error: harness settings nonprogramming-ack needs --yes to confirm\n",
            );

            process.exitCode = 2;
            return;
          }

          const acknowledged = parseBooleanFlag("--acknowledged", sub.sub.acknowledged,);
          if (acknowledged === undefined) { return; }
          return emit(
            json,
            await harnessNonprogrammingAck({
              token,
              profile: sub.sub.profile,
              use: sub.sub.use,
              acknowledged,
            },),
            "settings",
          );
        }
      }
    }

    case "projects": {
      const projects = sub.sub;
      if (
        (projects.action === "enrol" || projects.action === "heartbeat" ||
          projects.action === "delete") && !projects.yes
      ) {
        process.stderr.write(
          `error: harness projects ${projects.action} needs --yes to confirm\n`,
        );

        process.exitCode = 2;
        return;
      }

      switch (projects.action) {
        case "list":
          return emit(json, await harnessProjects({ token, },),);
        case "show":
          return emit(json, await harnessProject({ token, projectId: projects.projectId, },),);
        case "worktrees":
          return emit(
            json,
            await harnessProjectWorktrees({ token, projectId: projects.projectId, },),
          );
        case "worktree":
          return emit(
            json,
            await harnessProjectWorktree({
              token,
              projectId: projects.projectId,
              ref: projects.ref,
            },),
          );
        case "enrol":
          return emit(
            json,
            await harnessProjectEnrol({
              token,
              projectId: projects.projectId,
              instanceId: projects.instanceId,
              caps: projects.caps.length > 0 ? projects.caps : undefined,
            },),
          );
        case "heartbeat":
          return emit(
            json,
            await harnessProjectHeartbeat({
              token,
              projectId: projects.projectId,
              instanceId: projects.instanceId,
            },),
          );
        case "delete":
          return emit(
            json,
            await harnessProjectDelete({
              token,
              projectId: projects.projectId,
              instanceId: projects.instanceId,
            },),
          );
        case "instances":
          return emit(
            json,
            await harnessProjectInstances({ token, projectId: projects.projectId, },),
          );
      }
    }

    case "transcripts": {
      const transcripts = sub.sub;
      if (transcripts.action === "import" && !transcripts.yes) {
        process.stderr.write("error: harness transcripts import needs --yes to confirm\n",);
        process.exitCode = 2;
        return;
      }

      if (
        transcripts.action === "export" && transcripts.out !== undefined && transcripts.out !== "" && !transcripts.yes
      ) {
        process.stderr.write(
          "error: harness transcripts export --out needs --yes to confirm\n",
        );

        process.exitCode = 2;
        return;
      }

      switch (transcripts.action) {
        case "sources":
          return emit(json, await harnessTranscriptSources({ token, },),);
        case "sessions":
          return emit(
            json,
            await harnessTranscriptSessions({
              token,
              source: transcripts.source,
              limit: transcripts.limit,
              cursor: transcripts.cursor,
            },),
          );
        case "preview":
          return emit(
            json,
            await harnessTranscriptPreview({
              token,
              source: transcripts.source,
              locator: transcripts.locator,
              sessionId: transcripts.sessionId,
            },),
          );
        case "import":
          return emit(
            json,
            await harnessTranscriptImport({
              token,
              source: transcripts.source,
              locator: transcripts.locator,
              sessionId: transcripts.sessionId,
            },),
          );
        case "imports":
          return emit(json, await harnessTranscriptImportGet({ token, id: transcripts.id, },),);
        case "search":
          return emit(
            json,
            await harnessTranscriptSearch({
              token,
              query: transcripts.query,
              source: transcripts.source,
              sessionId: transcripts.sessionId,
              scope: transcripts.scope,
              limit: transcripts.limit,
              caseSensitive: transcripts.caseSensitive,
            },),
          );
        case "export": {
          const result = await harnessTranscriptExport({
            token,
            source: transcripts.source,
            locator: transcripts.locator,
            sessionId: transcripts.sessionId,
            format: transcripts.format,
            includeChildren: transcripts.includeChildren,
          },);

          if (!result.ok) { return emit(json, result,); }

          const routed = writeTranscriptExportOutput(result.data, {
            out: transcripts.out,
            yes: transcripts.yes,
          },);

          if (!routed.ok) {
            process.stderr.write(`error: ${routed.error}\n`,);
            process.exitCode = routed.status ?? 1;
            return;
          }

          if (json) {
            emit(true, routed,);
            return;
          }

          if (routed.data.written) {
            process.stdout.write(`${routed.data.out ?? transcripts.out ?? ""}\n`,);
            return;
          }

          process.stdout.write(routed.data.content ?? "",);
          return;
        }
      }
    }

    case "reports": {
      if (sub.sub.action === "list") {
        return emit(
          json,
          await harnessReports({
            token,
            limit: sub.sub.limit,
            offset: sub.sub.offset,
            source: sub.sub.source,
            category: sub.sub.category,
            tool: sub.sub.tool,
            dedupeKey: sub.sub.dedupeKey,
          },),
          "reports",
        );
      }

      if (!sub.sub.yes) {
        process.stderr.write("error: harness reports post needs --yes to confirm\n",);
        process.exitCode = 2;
        return;
      }

      const body = sub.sub.body === undefined ? {} : parseJsonBody(sub.sub.body,);
      if (body === undefined) { return; }
      const merged: Record<string, unknown> = { ...body, };
      for (
        const [key, value,] of [
          ["source", sub.sub.source,],
          ["category", sub.sub.category,],
          ["tool", sub.sub.tool,],
          ["detail", sub.sub.detail,],
          ["profile", sub.sub.profile,],
          ["branch", sub.sub.branch,],
          ["git_sha", sub.sub.gitSha,],
          ["dedupe_key", sub.sub.dedupeKey,],
        ] as const
      ) {
        if (value !== undefined) { merged[key] = value; }
      }

      for (
        const [flag, key, value,] of [
          ["--attempt", "attempt", sub.sub.attempt,],
          ["--max-attempts", "max_attempts", sub.sub.maxAttempts,],
          ["--duration-ms", "duration_ms", sub.sub.durationMs,],
        ] as const
      ) {
        if (value === undefined) { continue; }
        const parsedInteger = Number(value,);
        if (!Number.isInteger(parsedInteger,)) {
          process.stderr.write(`error: ${flag} must be an integer\n`,);
          process.exitCode = 2;
          return;
        }

        merged[key] = parsedInteger;
      }

      for (const key of ["source", "category", "tool", "detail",] as const) {
        const value = merged[key];
        if (typeof value !== "string" || value.trim() === "") {
          process.stderr.write(
            "error: reports post needs --body or --source/--category/--tool/--detail\n",
          );

          process.exitCode = 2;
          return;
        }
      }

      return emit(json, await harnessReportPost({ token, body: merged, },),);
    }

    case "check": {
      const report = sub.sub;
      if (report.latest && report.runId !== undefined) {
        process.stderr.write("error: --latest cannot be combined with --run-id\n",);
        process.exitCode = 2;
        return;
      }

      const result = await harnessCheckReport({
        token,
        runId: report.runId,
        worktreeId: report.worktree,
        latest: report.latest,
      },);

      if (json || !result.ok) { return emit(json, result,); }
      const data = result.data as CheckDigest | null;
      if (data && typeof data === "object" && data.kind === "check-report-digest") {
        process.stdout.write(`${formatCheckDigestText(data,)}\n`,);
      } else {
        process.stdout.write(`${formatHuman(result.data,)}\n`,);
      }

      process.exitCode = 0;
      return;
    }

    case "escalations": {
      if (sub.sub === undefined) {
        return emit(json, await harnessEscalations({ token, },), "escalations",);
      }

      if (!sub.sub.yes) {
        process.stderr.write(`error: harness escalations ${sub.sub.action} needs --yes to confirm\n`,);
        process.exitCode = 2;
        return;
      }

      return emit(json, await decideEscalation({ token, id: sub.sub.id, decision: sub.sub.action, },),);
    }

    case "worktrees": {
      if (sub.sub === undefined) {
        return emitWorktreeFormat(
          json,
          await harnessWorktreeStatus({ token, worktree: sub.worktree, },),
          formatWorktreeStatusHuman,
        );
      }

      if (
        sub.sub.targetAction !== undefined &&
        !(PREFLIGHT_ACTIONS as readonly string[]).includes(sub.sub.targetAction,)
      ) {
        process.stderr.write("error: --action must be one of finalize, commit, check, spawn\n",);
        process.exitCode = 2;
        return;
      }

      return emitWorktreeFormat(
        json,
        await harnessWorktreePreflight({
          token,
          worktree: sub.worktree,
          branch: sub.sub.branch,
          action: sub.sub.targetAction,
          base: sub.sub.base,
        },),
        formatWorktreePreflightHuman,
      );
    }
  }
}

/** Longest command-word prefix that matches curated usage lines. */
function usageFor(words: readonly string[],): { prefix: string; usage: string } | undefined {
  const [cmd,] = words;
  if (cmd === undefined) { return undefined; }
  const usage = USAGE[cmd];
  if (usage === undefined) { return undefined; }

  for (let n = words.length; n >= 1; n--) {
    const prefix = words.slice(0, n,).join(" ",);
    const lines = usage.split("\n",).filter((line,) => line.trimStart().startsWith(prefix,));
    if (lines.length > 0) { return { prefix, usage: lines.join("\n",), }; }
  }

  return { prefix: cmd, usage, };
}

/** Curated help for the given command words, or the full help text. */
function helpText(words: readonly string[],): string {
  const found = usageFor(words,);
  return found === undefined
    ? HELP_TEXT
    : `Usage: lolo ${found.prefix} [options]\n\n${found.usage}\nRun \`lolo --help\` for all commands.\n`;
}

function runHelp(cmd: HelpCommand, json: boolean,): void {
  const text = helpText(cmd.targets,);
  if (json) { process.stdout.write(jsonStringifyOr({ data: text, },) + "\n",); }
  else { process.stdout.write(text,); }

  process.exitCode = 0;
}

/** Global options that carry a value; their next argv slot is the value. */
const GLOBAL_VALUE_OPTIONS = new Set(["--instance", "--token", "--feature",],);

/** Bare command words in argv, skipping flags and global option values. */
function commandWords(argv: string[],): string[] {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (GLOBAL_VALUE_OPTIONS.has(arg,)) {
      i++;
      continue;
    }

    if (arg.startsWith("-",)) { continue; }
    words.push(arg,);
  }

  return words;
}

/** True when argv carries only global options, so the TUI is the target. */
function isGlobalOnly(argv: string[],): boolean {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") { continue; }
    if (GLOBAL_VALUE_OPTIONS.has(arg,) || GLOBAL_VALUE_OPTIONS.has(arg.split("=",)[0]!,)) {
      if (!arg.includes("=",)) { i++; }
      continue;
    }

    return false;
  }

  return true;
}

export async function main(argv: string[] = process.argv.slice(2,),): Promise<void> {
  // `--no-autostart` is a global escape hatch, not grammar: strip it before
  // parsing and forward it to the server boot below.
  const noAutoStart = argv.includes("--no-autostart",);
  const filtered = noAutoStart ? argv.filter((arg,) => arg !== "--no-autostart") : argv;

  // Local claim-solo command: own arg parsing/help (password prompt/env), no server/token boot.
  if (filtered[0] === "claim-solo" || filtered[0] === "user:claim-solo") {
    const { runClaimSoloCli, } = await import("../src/cli/claim-solo");
    process.exitCode = await runClaimSoloCli(filtered.slice(1,),);
    return;
  }

  // -h/--help is intercepted so it prints the curated HELP_TEXT instead of
  // the parser-genned per-node dump (JSON-escaped descriptions).
  if (filtered.some((arg,) => arg === "-h" || arg === "--help")) {
    process.stdout.write(helpText(commandWords(filtered,),),);
    process.exitCode = 0;
    return;
  }

  // Zero argv (or only global options) keeps the legacy TUI launch. The TUI
  // starts the local server itself, paint-first, so nothing is awaited here;
  // any real command goes through the grammar, so an unknown one is a parse
  // error instead of an accidental TUI boot.
  if (filtered.length === 0 || isGlobalOnly(filtered,)) {
    // The TUI boot reads the documented env opt-out; the flag was stripped.
    if (noAutoStart) { process.env.LOOP_LORE_NO_AUTOSTART = "1"; }
    createTUIApp();
    return;
  }

  // Pin the effective bind before any token or instance-dir resolution.
  setGlobalLogger(createLogger({ level: "error", },),);
  configureSymbols("auto",);
  try {
    // `state` and harness diagnostics are local: never let first-boot promotion
    // or slug-change backups write into the instance dir before dispatch.
    const words = commandWords(filtered,);
    const readOnly = words[0] === "state" ||
      (words[0] === "harness" && (words[1] === "doctor" || words[1] === "scratch"));

    const config = loadConfig(undefined, readOnly ? { skipFirstBootPromotion: true, } : {},);
    setEffectiveServerBind(config.server,);
    configureSymbols(config.tui.symbols,);
  } catch {
    // A broken config must not kill headless dispatch: path resolvers fall
    // back to env/PORT-derived instance dirs.
    process.stderr.write("warning: could not load config; using env/PORT-derived instance paths\n",);
  }

  const parsed = runScript(loloParser, {
    programName: "lolo",
    brief: "Loop Lore CLI — headless subcommands and TUI fallback.",
    description: DESCRIPTION,
    examples: EXAMPLES,
    version: { value: VERSION, option: { names: ["-v", "--version",], }, },
    help: { option: { names: ["-h", "--help",], }, },
    showDefault: true,
    errorExitCode: 2,
    args: filtered,
  },);

  const command = parsed.command;

  // Local scratch manifest/janitor: no token, API base, or server boot.
  if (command.action === "harness" && command.sub.action === "scratch") {
    runHarnessScratch(command.sub.sub, parsed.json,);
    return;
  }

  // Local preflight/diagnostic commands: no token, API base, or server boot.
  if (command.action === "init") {
    runInitCommand(command, parsed.json,);
    return;
  }

  if (command.action === "doctor") {
    await runDoctorCommand(parsed.json,);
    return;
  }

  if (command.action === "state") {
    runStateCommand(command.sub, parsed.json, parsed.instance,);
    return;
  }

  const token = resolveToken(parsed.token,);
  if (command.action === "harness" && command.sub.action === "doctor") {
    await runHarnessDoctorCommand(parsed.json, token,);
    return;
  }

  if (command.action !== "uninstall" && command.action !== "backends") {
    await ensureLocalServer({ noAutoStart, },);
  }

  if (command.action === "chat") { await runChat(command.sub, parsed.json, token,); }
  else if (command.action === "generate") { await runGenerate(command, parsed.json, token,); }
  else if (command.action === "assets") { await runAssets(command.sub, parsed.json, token,); }
  else if (command.action === "login") { await runLogin(command, parsed.json,); }
  else if (command.action === "logout") { await runLogout(parsed.json,); }
  else if (command.action === "whoami") { await runWhoami(parsed.json, token,); }
  else if (command.action === "byok") { await runByok(command.sub, parsed.json, token,); }
  else if (command.action === "uninstall") { await runUninstall(command, parsed.json,); }
  else if (command.action === "characters") { await runCharacters(command.sub, parsed.json, token,); }
  else if (command.action === "help") { runHelp(command, parsed.json,); }
  else if (command.action === "backends") { await runBackends(parsed.json, command,); }
  else if (command.action === "admin") { await runAdmin(command.sub, parsed.json, token,); }
  else if (command.action === "harness") { await runHarness(command.sub, parsed.json, token,); }
}

// Entry-point guard — inert on import; subcommand dispatch and TUI boot
// only run when executed directly (bun run bin/lolo.ts or installed bin/lolo).
if (import.meta.main) {
  try {
    await main();
  } catch (error: unknown) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    // A supervised first-boot retry keeps its 75; everything else is a crash.
    process.exitCode = error instanceof LocalServerStartError ? error.exitCode : 1;
  }
}
