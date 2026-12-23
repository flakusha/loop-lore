// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canonical registry of keys persisted in `users.settings`.
 *
 * Plain data only — no Elysia/Node/DB imports — so the same module can feed
 * the PATCH allowlist, the documentation-only TypeBox shape, the config-menu
 * catalog and the browser settings-page defaults.
 *
 * `surface: "ui"` means the settings page owns a state field for the key and
 * takes its initial value from `uiSettingDefaults()`. `"api-only"` keys may
 * be managed elsewhere (or by API clients) but get no settings-page state.
 */
export type UserSettingType = "boolean" | "string" | "number" | "enum" | "object";

export type UserSettingSurface = "ui" | "api-only";

/** Object value shape; `comfyUiModel` is resolved by the validation layer. */
export type UserSettingRecordValue = "unknown" | "boolean" | "string" | "comfyUiModel";

export interface UserSettingDescriptor {
  readonly key: string;
  readonly type: UserSettingType;
  readonly default: unknown;
  readonly surface: UserSettingSurface;
  readonly secret?: boolean;
  readonly options?: readonly string[];
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly integer?: boolean;
  readonly nullable?: boolean;
  readonly recordValue?: UserSettingRecordValue;
}

const registry = [
  { key: "theme", type: "string", default: "default", surface: "ui", maxLength: 128, },
  { key: "fontSize", type: "number", default: 16, surface: "api-only", minimum: 1, maximum: 1000, },
  { key: "locale", type: "string", default: "auto", surface: "ui", maxLength: 32, },
  { key: "provider", type: "string", default: "OpenAI", surface: "ui", maxLength: 64, },
  { key: "apiEndpoint", type: "string", default: "", surface: "ui", maxLength: 2048, },
  { key: "apiKey", type: "string", default: "", surface: "ui", secret: true, maxLength: 4096, },
  { key: "model", type: "string", default: "", surface: "ui", maxLength: 256, },
  { key: "temperature", type: "number", default: 1, surface: "ui", minimum: 0, maximum: 2, },
  { key: "maxTokens", type: "number", default: 128_000, surface: "ui", integer: true, minimum: 1, maximum: 1_000_000, },
  {
    key: "detailLevel",
    type: "enum",
    default: "Immersion",
    surface: "ui",
    options: ["Immersion", "Basic", "Detailed",],
  },
  { key: "auto_rename_enabled", type: "boolean", default: true, surface: "api-only", },
  { key: "displayName", type: "string", default: "", surface: "ui", maxLength: 128, },
  { key: "birthDate", type: "string", default: "", surface: "ui", maxLength: 32, },
  {
    key: "customInstructions",
    type: "string",
    default: null,
    surface: "api-only",
    maxLength: 5000,
    nullable: true,
  },
  { key: "notifications", type: "object", default: {}, surface: "api-only", recordValue: "unknown", },
  {
    key: "backupEnabled",
    type: "boolean",
    default: false,
    surface: "ui",
  },
  {
    key: "backupTypes",
    type: "object",
    default: { chat: true, asset: true, world: false, lore: false, },
    surface: "ui",
    recordValue: "boolean",
  },
  { key: "comfyUiModels", type: "object", default: {}, surface: "api-only", recordValue: "comfyUiModel", },
  { key: "contentLocale", type: "string", default: "", surface: "ui", maxLength: 32, },
  { key: "workflowSelections", type: "object", default: {}, surface: "ui", recordValue: "string", },
  { key: "enterToSend", type: "boolean", default: true, surface: "ui", },
  { key: "autoScroll", type: "boolean", default: true, surface: "ui", },
  { key: "inlinePreview", type: "boolean", default: true, surface: "ui", },
  { key: "tablesAsCards", type: "boolean", default: false, surface: "ui", },
] as const satisfies readonly UserSettingDescriptor[];

export const USER_SETTINGS: readonly UserSettingDescriptor[] = registry;

export type UserSettingKey = (typeof registry)[number]["key"];

/** Initial values for the settings-page state fields owned by the registry. */
export function uiSettingDefaults(): Record<string, unknown> {
  return Object.fromEntries(
    USER_SETTINGS.filter((descriptor,) => descriptor.surface === "ui")
      .map((descriptor,) => [descriptor.key, descriptor.default,]),
  );
}
