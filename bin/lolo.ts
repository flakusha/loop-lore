#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * bin/lolo.ts — Loop Lore CLI: headless subcommands + TUI fallback.
 *
 * Headless (planned-new per TASK-headless-cli-chat-generate /
 * TASK-headless-cli-assets-characters):
 *   lolo chat create|send|history, lolo generate [--stream],
 *   lolo assets upload|link, lolo characters create|import.
 * No subcommand (or `-h`) keeps the legacy behavior: launch the TUI via
 * {@link createTUIApp}. `--json` prints a parseable `{ data }` / `{ error }`
 * envelope and exits non-zero on API error; without it output is a
 * human-readable table. Auth mirrors the TUI: Bearer `[tui].sessionToken`
 * (via `--token` or `config.tui.sessionToken`), base URL from
 * `LOOP_LORE_API_BASE_URL` (default `http://localhost:3000`).
 */

// --instance must apply before any config module freezes DATA_DIR at import.
import "../src/config/instance-flag";
import { randomUUID, } from "node:crypto";
import { readFileSync, } from "node:fs";
import { readSessionToken, } from "../src/auth/session-token";
import { addByokKey, deleteByokKey, listByokKeys, } from "../src/cli/byok";
import {
  headlessAssetLink,
  headlessAssetUpload,
  headlessCharacterCreate,
  headlessCharacterImport,
  headlessChatCreate,
  headlessChatHistory,
  headlessChatSend,
  headlessGenerate,
  headlessGenerateStream,
  type HeadlessResult,
} from "../src/cli/headless";
import { login, logout, promptPassword, whoami, } from "../src/cli/login";
import { loadConfig, } from "../src/config/load";
import { setEffectiveServerBind, } from "../src/config/state-dir";
import { createLogger, } from "../src/logger";
import { createTUIApp, } from "../src/tui/app";
import { jsonStringifyOr, safeJsonParse, } from "../src/utils";

import "../src/config/feature-flag";

const COMMANDS: Record<string, true> = {
  chat: true,
  generate: true,
  assets: true,
  characters: true,
  login: true,
  logout: true,
  whoami: true,
  byok: true,
  uninstall: true,
  backends: true,
  help: true,
};

const packageJson = safeJsonParse<{ version: string }>(
  readFileSync(new URL("../package.json", import.meta.url,), "utf8",),
);

if (!packageJson.ok) { throw new Error("could not read package.json version",); }
const VERSION = packageJson.value.version;

/** Per-command usage, also composed into the top-level help text. */
const USAGE: Record<string, string> = {
  chat: [
    "  chat create --name N [--json]",
    "  chat send <chatId> -m TEXT [--idempotency-key K] [--asset <assetId>...] [--json]",
    "  chat history <chatId> [--page N] [--page-size N] [--json]",
  ].join("\n",),
  generate: `  generate --chat-id C --parent P --actor A [--prompt P] [--idempotency-key K]
             [--provider P] [--model M] [--temperature T] [--max-tokens N] [--stream] [--json]`,
  assets: [
    "  assets upload <file> [--alt-text T] [--json]",
    "  assets link <assetId> --chat <chatId> [--json]",
  ].join("\n",),
  characters: [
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
  help: "  help [command]                              Show this help text (or one command's usage)",
};

const HELP_TEXT = `lolo — Loop Lore CLI (headless subcommands + TUI)

Usage: lolo [options] [command]

Commands:
${Object.values(USAGE,).join("\n",)}

Options:
  -h, --help       Show this help text (or per-command usage) and exit
  -v, --version    Print the lolo version and exit
  --instance NAME  State instance dir ($STATE_ROOT/<name>/; default: LOOP_LORE_INSTANCE or port-derived)
  --token TOKEN    Bearer token for headless calls (default: stored session token)
  --json           Print a parseable { data } / { error } envelope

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

Secrets:
  Omit --password / --key to enter the secret at the prompt; argv secrets are
  visible to other processes on this host.

Environment:
  LOOP_LORE_API_BASE_URL   API base URL (default: http://localhost:3000)
`;

/** Parsed global flags shared by every subcommand. */
interface GlobalFlags {
  help: boolean;
  json: boolean;
  version: boolean;
  token: string | undefined;
  unknown: string[];
  rest: string[];
}

// Flags accepted somewhere in the hand parser. Unknown ones are collected,
// never silently dropped together with the value that follows them.
const VALUE_FLAGS: Record<string, true> = {
  "--token": true,
  "--instance": true,
  "--name": true,
  "-n": true,
  "--message": true,
  "-m": true,
  "--idempotency-key": true,
  "--asset": true,
  "--page": true,
  "--page-size": true,
  "--chat-id": true,
  "--parent": true,
  "--actor": true,
  "--prompt": true,
  "-p": true,
  "--provider": true,
  "--model": true,
  "--temperature": true,
  "--max-tokens": true,
  "--alt-text": true,
  "--chat": true,
  "--display-name": true,
  "--description": true,
  "--personality": true,
  "--appearance": true,
  "--scenario": true,
  "--system-prompt": true,
  "--avatar": true,
  "--username": true,
  "-u": true,
  "--password": true,
  "--key": true,
};

const BOOL_FLAGS: Record<string, true> = {
  "--stream": true,
  "--purge": true,
  "--keep-data": true,
  "--backup-first": true,
  "--dry-run": true,
  "--strict": true,
};

/** Flags consumed only by the non-streaming generate path. */
const STREAM_IGNORED_FLAGS = [
  "--prompt",
  "-p",
  "--idempotency-key",
  "--provider",
  "--model",
  "--temperature",
  "--max-tokens",
] as const;

function parseGlobal(argv: string[],): GlobalFlags {
  const flags: GlobalFlags = { help: false, json: false, version: false, token: undefined, unknown: [], rest: [], };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=",);
    const name = eq >= 0 ? arg.slice(0, eq,) : arg;
    // --instance was applied to the env at import; strip both spellings so it
    // never masquerades as a subcommand.
    if (name === "--instance") {
      if (eq < 0) { i++; }
      continue;
    }

    if (name === "--token") {
      flags.token = eq >= 0 ? arg.slice(eq + 1,) : argv[i + 1];
      if (eq < 0) { i++; }
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }

    if (arg === "--json") {
      flags.json = true;
      continue;
    }

    if (arg === "--version" || arg === "-v") {
      flags.version = true;
      continue;
    }

    if (VALUE_FLAGS[name]) {
      flags.rest.push(arg,);
      if (eq < 0) {
        const value = argv[i + 1];
        if (value !== undefined) {
          flags.rest.push(value,);
          i++;
        }
      }

      continue;
    }

    if (BOOL_FLAGS[name] && eq < 0) {
      flags.rest.push(arg,);
      continue;
    }

    if (arg.startsWith("-",)) {
      flags.unknown.push(arg,);
      continue;
    }

    flags.rest.push(arg,);
  }

  return flags;
}

function resolveToken(cliToken: string | undefined,): string | undefined {
  return cliToken ?? readSessionToken();
}

function takeValue(args: string[], ...names: string[]): string | undefined {
  for (const name of names) {
    const eq = args.find((a,) => a.startsWith(`${name}=`,));
    if (eq) { return eq.slice(name.length + 1,); }
    const idx = args.indexOf(name,);
    if (idx >= 0 && idx + 1 < args.length) { return args[idx + 1]; }
  }

  return undefined;
}

function takeAll(args: string[], ...names: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eqName = names.find((n,) => arg.startsWith(`${n}=`,));
    if (eqName) {
      out.push(arg.slice(eqName.length + 1,),);
      continue;
    }

    if (names.includes(arg,) && i + 1 < args.length) {
      out.push(args[i + 1]!,);
      i++;
    }
  }

  return out;
}

function positional(args: string[],): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("-",)) {
      if (arg.includes("=",)) { continue; }
      i++;
      continue;
    }

    out.push(arg,);
  }

  return out;
}

function emit(json: boolean, result: HeadlessResult<unknown>,): void {
  const code = result.ok ? 0 : 1;
  if (json) {
    process.stdout.write(`${jsonStringifyOr(result.ok ? { data: result.data, } : { error: result.error, },)}\n`,);
    process.exitCode = code;
    return;
  }

  if (!result.ok) {
    process.stderr.write(`error: ${result.error}\n`,);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`${formatHuman(result.data,)}\n`,);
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

async function runChat(args: string[], flags: GlobalFlags, token: string | undefined,): Promise<void> {
  const [sub, ...restArgs] = args;
  if (sub === "create") {
    const name = takeValue(restArgs, "--name", "-n",) ?? "untitled";
    return emit(flags.json, await headlessChatCreate(name, token,),);
  }

  if (sub === "send") {
    const [chatId,] = positional(restArgs,);
    const content = takeValue(restArgs, "--message", "-m",);
    if (!chatId || !content) {
      process.stderr.write("usage: lolo chat send <chatId> -m TEXT\n",);
      process.exit(2,);
    }

    const idempotencyKey = takeValue(restArgs, "--idempotency-key",);
    const assetIds = takeAll(restArgs, "--asset",);
    return emit(
      flags.json,
      await headlessChatSend(chatId, content, token, {
        ...(idempotencyKey ? { idempotencyKey, } : {}),
        ...(assetIds.length > 0 ? { attachments: assetIds.map((assetId,) => ({ assetId, })), } : {}),
      },),
    );
  }

  if (sub === "history") {
    const [chatId,] = positional(restArgs,);
    if (!chatId) {
      process.stderr.write("usage: lolo chat history <chatId>\n",);
      process.exit(2,);
    }

    const page = Number(takeValue(restArgs, "--page",) ?? "1",);
    const pageSize = Number(takeValue(restArgs, "--page-size",) ?? "20",);
    return emit(flags.json, await headlessChatHistory(chatId, token, page, pageSize,),);
  }

  process.stderr.write("usage: lolo chat create|send|history\n",);
  process.exit(2,);
}

async function runGenerate(args: string[], flags: GlobalFlags, token: string | undefined,): Promise<void> {
  const chatId = takeValue(args, "--chat-id",);
  const parent = takeValue(args, "--parent",);
  const actor = takeValue(args, "--actor",);
  if (!chatId || !parent || !actor) {
    process.stderr.write("usage: lolo generate --chat-id C --parent P --actor A\n",);
    process.exit(2,);
  }

  if (args.includes("--stream",)) {
    const ignored = STREAM_IGNORED_FLAGS.filter((flag,) =>
      args.some((arg,) => arg === flag || arg.startsWith(`${flag}=`,))
    );

    if (ignored.length > 0) {
      process.stderr.write(`warning: --stream ignores ${ignored.join(", ",)}\n`,);
    }

    const result = await headlessGenerateStream(chatId, token,);
    if (!result.ok) { return emit(flags.json, result,); }
    if (flags.json) {
      process.stdout.write(`${jsonStringifyOr({ data: result.data, },)}\n`,);
    } else {
      process.stdout.write(`${result.data.text}\n`,);
    }

    process.exitCode = 0;
    return;
  }

  const prompt = takeValue(args, "--prompt", "-p",);
  const idempotencyKey = takeValue(args, "--idempotency-key",) ?? randomUUID();
  const provider = takeValue(args, "--provider",);
  const modelId = takeValue(args, "--model",);
  const temperatureRaw = takeValue(args, "--temperature",);
  const maxTokensRaw = takeValue(args, "--max-tokens",);
  return emit(
    flags.json,
    await headlessGenerate({
      chatId,
      parentMessageId: parent,
      actorId: actor,
      idempotencyKey,
      stream: false,
      ...(prompt ? { prompt: [{ role: "user" as const, content: prompt, },], } : {}),
      ...(provider ? { provider, } : {}),
      ...(modelId ? { modelId, } : {}),
      ...(temperatureRaw !== undefined ? { temperature: Number(temperatureRaw,), } : {}),
      ...(maxTokensRaw !== undefined ? { maxTokens: Number(maxTokensRaw,), } : {}),
    }, token,),
  );
}

async function runAssets(args: string[], flags: GlobalFlags, token: string | undefined,): Promise<void> {
  const [sub, ...restArgs] = args;
  if (sub === "upload") {
    const [file,] = positional(restArgs,);
    if (!file) {
      process.stderr.write("usage: lolo assets upload <file>\n",);
      process.exit(2,);
    }

    const altText = takeValue(restArgs, "--alt-text",);
    return emit(flags.json, await headlessAssetUpload(file, token, altText,),);
  }

  if (sub === "link") {
    const [assetId,] = positional(restArgs,);
    const chatId = takeValue(restArgs, "--chat",);
    if (!assetId || !chatId) {
      process.stderr.write("usage: lolo assets link <assetId> --chat <chatId>\n",);
      process.exit(2,);
    }

    return emit(flags.json, await headlessAssetLink(assetId, chatId, token,),);
  }

  process.stderr.write("usage: lolo assets upload|link\n",);
  process.exit(2,);
}

function fieldOpts(args: string[],): Record<string, string> {
  const out: Record<string, string> = {};
  const pairs: [string, string,][] = [
    ["--description", "description",],
    ["--personality", "personality",],
    ["--appearance", "appearance",],
    ["--scenario", "scenario",],
    ["--system-prompt", "systemPrompt",],
    ["--avatar", "assetId",],
  ];

  for (const [flagName, key,] of pairs) {
    const value = takeValue(args, flagName,);
    if (value !== undefined) { out[key] = value; }
  }

  return out;
}

async function runCharacters(args: string[], flags: GlobalFlags, token: string | undefined,): Promise<void> {
  const [sub, ...restArgs] = args;
  if (sub === "create") {
    const displayName = takeValue(restArgs, "--display-name",);
    if (!displayName) {
      process.stderr.write("usage: lolo characters create --display-name N\n",);
      process.exit(2,);
    }

    return emit(
      flags.json,
      await headlessCharacterCreate({
        displayName,
        ...fieldOpts(restArgs,),
      }, token,),
    );
  }

  if (sub === "import") {
    const [file,] = positional(restArgs,);
    if (!file) {
      process.stderr.write("usage: lolo characters import <card.png|json|charx>\n",);
      process.exit(2,);
    }

    return emit(flags.json, await headlessCharacterImport(file, token,),);
  }

  process.stderr.write("usage: lolo characters create|import\n",);
  process.exit(2,);
}

async function runUninstall(args: string[],): Promise<void> {
  const purge = args.includes("--purge",);
  const keepData = args.includes("--keep-data",);
  const backupFirst = args.includes("--backup-first",);
  const dryRun = args.includes("--dry-run",);
  const plan = [
    keepData ? "build outputs (.tmp, dist, node_modules)" : "app + build + data",
    purge ? "PURGE: data root removed" : "data preserved",
  ];

  process.stdout.write(`uninstall plan: ${plan.join("; ",)}\n`,);
  process.stdout.write(`backup-first: ${backupFirst}; dry-run: ${dryRun}\n`,);
  process.stdout.write(
    "operator-owned leftovers (NOT deleted): external binaries, ComfyUI, systemd units, Docker volumes, PATH symlinks\n",
  );

  process.stdout.write("no secure wipe performed; secrets may remain recoverable\n",);
  process.stderr.write("not implemented — see TASK-deinstallation-scenarios-clean-removal\n",);
  process.exitCode = 2;
}

async function runBackends(args: string[], flags: GlobalFlags,): Promise<void> {
  const { preflight, } = await import("../src/services/backends");
  const strict = args.includes("--strict",);
  const report = preflight();
  if (flags.json) {
    process.stdout.write(jsonStringifyOr({ backends: report, },) + "\n",);
  } else {
    for (const r of report) {
      process.stdout.write(`${r.id}: ${r.status}${r.hint ? " - " + r.hint : ""}\n`,);
    }
  }

  if (strict && report.some((r,) => r.status === "missing")) {
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

async function runLogin(args: string[], flags: GlobalFlags,): Promise<void> {
  const username = takeValue(args, "--username", "-u",);
  if (!username) {
    process.stderr.write("error: --username is required\n",);
    process.exit(2,);
  }

  const password = takeValue(args, "--password", "-p",);
  if (password !== undefined) {
    process.stderr.write("warning: --password is visible in process listings; omit it to use the prompt\n",);
  }

  return emit(flags.json, await login({ username, ...(password !== undefined ? { password, } : {}), },),);
}

async function runLogout(flags: GlobalFlags,): Promise<void> {
  return emit(flags.json, await logout(),);
}

async function runWhoami(flags: GlobalFlags, token: string | undefined,): Promise<void> {
  return emit(flags.json, await whoami({ token, },),);
}

async function runByok(args: string[], flags: GlobalFlags, token: string | undefined,): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "add") {
    const provider = takeValue(rest, "--provider",);
    if (!provider) {
      process.stderr.write("error: byok add needs --provider\n",);
      process.exit(2,);
    }

    const keyArg = takeValue(rest, "--key",);
    if (keyArg !== undefined) {
      process.stderr.write("warning: --key is visible in process listings; omit it to use the prompt\n",);
    }

    const key = keyArg ?? await promptPassword();
    if (key.trim() === "") {
      process.stderr.write("error: byok add needs a non-empty API key\n",);
      process.exit(2,);
    }

    return emit(flags.json, await addByokKey({ provider, key, token, },),);
  }

  if (sub === "delete") {
    const provider = takeValue(rest, "--provider",);
    if (!provider) {
      process.stderr.write("error: byok delete needs --provider\n",);
      process.exit(2,);
    }

    return emit(flags.json, await deleteByokKey({ provider, token, },),);
  }

  if (sub && sub !== "list") {
    process.stderr.write(`error: unknown byok action: ${sub}\n`,);
    process.exit(2,);
  }

  return emit(flags.json, await listByokKeys({ token, },),);
}

async function main(): Promise<void> {
  const flags = parseGlobal(Bun.argv.slice(2,),);
  if (flags.unknown.length > 0) {
    process.stderr.write(`unknown flag: ${flags.unknown.join(", ",)}\nRun \`lolo --help\` for usage.\n`,);
    process.exit(2,);
  }

  if (flags.version) {
    process.stdout.write(`lolo ${VERSION}\n`,);
    process.exitCode = 0;
    return;
  }

  if (flags.help) {
    const command = flags.rest[0];
    if (command && USAGE[command]) {
      process.stdout.write(`${USAGE[command]}\nRun \`lolo --help\` for all commands.\n`,);
    } else {
      process.stdout.write(HELP_TEXT,);
    }

    process.exitCode = 0;
    return;
  }

  // Pin the effective bind before any token or instance-dir resolution.
  createLogger();
  try {
    setEffectiveServerBind(loadConfig().server,);
  } catch {
    // A broken config must not kill headless dispatch: path resolvers fall
    // back to env/PORT-derived instance dirs.
    process.stderr.write("warning: could not load config; using env/PORT-derived instance paths\n",);
  }

  const [command, ...rest] = flags.rest;
  if (command === "help") {
    const requested = rest[0];
    if (requested && USAGE[requested]) {
      process.stdout.write(`${USAGE[requested]}\nRun \`lolo --help\` for all commands.\n`,);
    } else {
      process.stdout.write(HELP_TEXT,);
    }

    process.exitCode = 0;
    return;
  }

  if (!command || !COMMANDS[command]) {
    if (command) {
      process.stderr.write(`unknown command: ${command}\nRun \`lolo --help\` for usage.\n`,);
      process.exit(2,);
    }

    // Legacy behavior: no subcommand boots the terminal UI.
    createTUIApp();
    return;
  }

  const token = resolveToken(flags.token,);
  if (command === "chat") { await runChat(rest, flags, token,); }
  else if (command === "generate") { await runGenerate(rest, flags, token,); }
  else if (command === "assets") { await runAssets(rest, flags, token,); }
  else if (command === "login") { await runLogin(rest, flags,); }
  else if (command === "logout") { await runLogout(flags,); }
  else if (command === "whoami") { await runWhoami(flags, token,); }
  else if (command === "byok") { await runByok(rest, flags, token,); }
  else if (command === "uninstall") { await runUninstall(rest,); }
  else if (command === "backends") { await runBackends(rest, flags,); }
  else { await runCharacters(rest, flags, token,); }
}

// Entry-point guard — inert on import; subcommand dispatch and TUI boot
// only run when executed directly (bun run bin/lolo.ts or installed bin/lolo).
if (import.meta.main) {
  try {
    await main();
  } catch (error: unknown) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    process.exitCode = 1;
  }
}
