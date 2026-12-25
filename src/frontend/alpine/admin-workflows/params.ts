// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Exposed-parameter projection for the workflow setup view: one row per
 * declared parameter, with its binding target resolved from the stored
 * binding spec when one exists. Model/checkpoint/LoRA parameters are
 * parameters like any other (they are `{{placeholders}}` in the graph),
 * so they surface here without a separate model-discovery path.
 */
import { isRecord, safeJsonStringify, } from "../../../utils";

/** One exposed parameter as the setup table renders it. */
export interface ExposedParameterRow {
  name: string;
  type: string;
  label: string;
  binding: string;
  defaultText: string;
  optionsText: string;
}

/** Render a stored scalar for the table; objects stay readable JSON. */
function text(value: unknown,): string {
  if (value === null || value === undefined) { return ""; }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value,);
  }

  const rendered = safeJsonStringify(value,);
  return rendered.ok ? rendered.value : "";
}

/**
 * The `node.input` (or `ClassType.input`) a binding rule targets.
 * @param rule - One untrusted binding rule
 * @returns Target text, or "" when the rule names no readable target
 */
function ruleTarget(rule: Record<string, unknown>,): string {
  const target = isRecord(rule.target,) ? rule.target : isRecord(rule.targetTemplate,) ? rule.targetTemplate : null;
  if (!target) { return ""; }
  const where = text(target.node,) || text(target.classType,);
  const input = text(target.input,);
  return where && input ? `${where}.${input}` : where || input;
}

/**
 * Every binding target declared for one parameter name, joined for display.
 * @param spec - Stored binding spec (`payload.bindings`), untrusted shape
 * @param name - Parameter name
 * @returns Joined targets, or "" when no rule binds the parameter
 */
function bindingText(spec: unknown, name: string,): string {
  if (!isRecord(spec,) || !Array.isArray(spec.bindings,)) { return ""; }
  return spec.bindings
    .filter((rule,) => isRecord(rule,) && rule.parameter === name)
    .map((rule,) => ruleTarget(rule as Record<string, unknown>,))
    .filter((target,) => target !== "")
    .join("; ",);
}

/**
 * Project a stored workflow payload onto exposed-parameter rows.
 * @param payload - Detail-endpoint payload (`parameters` + optional `bindings`)
 * @returns One row per declared parameter, in declaration order
 */
export function exposedParameterRows(payload: unknown,): ExposedParameterRow[] {
  if (!isRecord(payload,) || !Array.isArray(payload.parameters,)) { return []; }

  return payload.parameters
    .filter((parameter,) => isRecord(parameter,) && typeof parameter.name === "string")
    .map((parameter,) => {
      const record = parameter as Record<string, unknown>;
      const name = String(record.name,);
      const options = Array.isArray(record.options,)
        ? record.options.map((option,) =>
          isRecord(option,) ? text(option.label,) || text(option.value,) : text(option,)
        ).filter((o,) => o !== "").join(", ",)
        : "";

      return {
        name,
        type: text(record.type,) || "—",
        label: text(record.label,) || name,
        binding: bindingText(payload.bindings, name,) || "—",
        defaultText: text(record.default,) || "—",
        optionsText: options || "—",
      };
    },);
}
