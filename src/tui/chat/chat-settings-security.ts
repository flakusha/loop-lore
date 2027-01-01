// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Key-management and encryption verbs for the chat-settings commands
 * (`/keys`, `/encryption`), moved verbatim out of
 * `chat-settings-commands.ts` so the dispatcher stays under the size
 * budget. Called from `dispatchChatSettingsCommand`; no import cycle (this
 * module never imports it).
 */
import {
  createKey,
  listKeys,
  loadEncryptionStatus,
  revokeKey,
  rotateKey,
} from "../security-api";
import { confirmed, report, } from "./chat-settings-format";
import type { ChatHost, } from "./types";

/**
 * Handle the `/keys` and `/encryption` verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param parts - whitespace-split input tokens
 * @param name - the slash verb (without the leading `/`)
 * @returns true when the verb was one of these commands
 */
export async function dispatchSecurityCommand(
  host: ChatHost,
  parts: string[],
  name: string,
): Promise<boolean> {
  if (name !== "keys" && name !== "encryption") { return false; }

  if (name === "keys") {
    const action = parts[1] ?? "list";
    if (action === "create") {
      const keyName = parts.slice(2,).join(" ",);
      if (!keyName) {
        host.showError("Usage: /keys create <name>",);
        return true;
      }

      const result = await createKey({ name: keyName, sessionToken: host.sessionToken, },);
      // Render explicit non-secret fields only — never the raw payload.
      report(host, result, (data,) => `Key created: ${data.id} (${data.name}, ${data.status})`,);
      return true;
    }

    if (action === "rotate") {
      if (!confirmed(parts,)) {
        host.showError("Usage: /keys rotate confirm",);
        return true;
      }

      const result = await rotateKey({ sessionToken: host.sessionToken, },);
      report(host, result, (data,) => `Primary key rotated: ${data.id}.`,);
      return true;
    }

    if (action === "revoke") {
      const id = parts[2];
      if (!id || !confirmed(parts,)) {
        host.showError("Usage: /keys revoke <id> confirm",);
        return true;
      }

      const result = await revokeKey({ id, sessionToken: host.sessionToken, },);
      report(host, result, (data,) => `Key revoked: ${data.id}.`,);
      return true;
    }

    const result = await listKeys({ sessionToken: host.sessionToken, },);
    report(host, result, (data,) =>
      data.keys.length > 0
        ? data.keys.map((key, index,) => `${index + 1}. ${key.id} ${key.name} (${key.status})`).join("\n",)
        : "(no keys)",);

    return true;
  }

  if (name !== "encryption") { return false; }

  // name === "encryption" (migrate/verify have no server route — see security-api.ts)
  if (parts[1] === "migrate" || parts[1] === "verify") {
    host.showError("Encryption migrate/verify is not available: the server exposes no such route.",);
    return true;
  }

  const result = await loadEncryptionStatus({ sessionToken: host.sessionToken, },);
  report(
    host,
    result,
    (data,) =>
      `Encryption ${data.encryptionEnabled ? "enabled" : "disabled"}; anonymous mode ${
        data.anonymousMode ? "on" : "off"
      }.`,
  );

  return true;
  return true;
}
