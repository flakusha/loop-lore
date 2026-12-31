<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Diagnose the Krea 2 reference-edit failure

**Status:** In Progress
**Priority:** high
**Effort:** Small
**Epic:** epic-reference-conditioned-generation
**Related:** `TASK-krea-2-reference-edit-template.md`, `TASK-reference-capability-probe-runtime.md`, `epic-comfyui-plugin.md`, `epic-model-family-presets.md`
**Summary:** See ## Summary below.
**Context:** See ## Context below.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Summary

Find out why Krea 2 reference editing "does not work" and record the answer. A
diagnosis with a named root cause, not a retest.

## Context

`epic-comfyui-plugin.md` carries the claim in two places and both hedge:

- *Practical Testing Results*: "Krea 2 Edit | **Not working** | Samples look good,
  needs retest"
- *Phase 3*: "Krea 2 template (after retest root-causes the current failure)"
- *Open Questions* #6: "Why does it fail in ComfyUI? Machine-specific or model issue?"

`epic-assistant-generation-extensions.md` repeats it as "Not working | ~12GB |
Needs retest". Nobody has investigated it. The phrase "samples look good"
next to "not working" is the tell: the outputs are probably fine and something in
the *pipeline* is wrong, not the model.

This is separated from the template ticket deliberately. Writing a workflow JSON
for a model whose failure mode is unknown produces a template that reproduces the
failure. Diagnosis first, template second
(`TASK-krea-2-reference-edit-template.md`).

Candidate causes worth testing in order of cheapness — none of these require
guessing from the outside:

1. ~~Substitutor type coercion.~~ **Already fixed — do not spend time here.**
   The typed passthrough ships: `substituteValue`
   (`src/generation/workflow-substitutor.ts:132-137`) matches the whole-string case
   with `WHOLE_PLACEHOLDER_RE` and returns `vars[key]` unchanged, so
   `"{{width}}"` with `width: 768` yields the **number** `768`. Only mixed
   content (`"a {{prompt}} b"`), which has no single type to preserve,
   interpolates through `String(...)` (`:139-142`). ComfyUI's `/prompt` `INT`
   validator is therefore satisfied for both `configs/workflows/txt2img.json` and
   `img2img.json`. `epic-comfyui-first-class-citizen.md` still lists this as open
   *Defect 1*; that checklist entry is stale here — re-verify before relying on it,
   exactly as for item 2.
2. ~~LoRA node-id allocation.~~ **Ruled out — do not spend time here.**
   `injectComfyUILora` used to derive its node id with
   `Math.max(...Object.keys(nodes).map(Number)) + 1`, which is `NaN` on
   colon-grouped ids like `60:45`. That is **fixed**: it now calls the shared
   `allocateNodeId` (`src/generation/node-id.ts:20`, called at
   `src/generation/lora/discovery-comfyui.ts:196-198`, with the `NaN` failure named
   in the comment there). `buildLoraNodes` is fixed by the same work — its
   `reserved` parameter is required precisely because ids used to be hardcoded
   from 100 (`src/image-edit/templates/builtin/lora.ts:37-54`).
   `epic-comfyui-first-class-citizen.md` still lists both as open defects; that
   checklist is stale here. Re-verify any of its defect claims against the code
   before acting on them.
3. **Not the model.** The recorded ~12GB VRAM is an estimate from a session that
   also recorded "strange results" for Klein — the environment, not the model, may
   be the variable.

The probe (`TASK-reference-capability-probe-runtime.md`) does the pre-flight
node-pack check and the reference-count sweep; this ticket supplies the
Krea-2-specific hypothesis and the write-up.

## Acceptance Criteria

- [ ] The failing configuration is reproduced from a clean state, with the exact
      workflow JSON and the exact error or wrong output captured
- [x] Root cause is named specifically — a file, a line, or a node misconfiguration (static: the shipped graph has no edit input at all — see Resolution)
      — not "the model does not work" or "needs retest"
- [ ] Candidates 1–3 above are each explicitly eliminated with evidence, so the
      answer is not "we tried some things"
- [ ] If the root cause is a **pipeline** defect (substitutor, node-id allocation),
      that defect is filed or linked as its own ticket and this ticket closes with
      the link — the pipeline fix must not be smuggled in here
- [ ] `epic-comfyui-plugin.md` and `epic-assistant-generation-extensions.md` gain a
      corrected status line naming the cause, replacing the hedged prose
- [ ] `bun run check` green (owned by finalize)

## Resolution (partial — static diagnosis, beyond-0101b lane D)

Static root cause: the shipped Krea 2 graph is text-to-image only. `configs/workflows/krea2-v1.json` class types: SaveImageAdvanced, VAEDeGrid, VAEDecode, VAELoader, KSampler, UNETLoader, ModelAttentionBackend, CLIPLoader, CLIPTextEncode x2, EmptyLatentImage — no `LoadImage`, no `VAEEncode`, no image-conditioning input. (Contrast `qwen-image-2-1-image-edit-v1.json`: 8x `LoadImage`.) The planned `configs/workflows/krea2-edit.json` (epic-comfyui-plugin.md:196) does not exist. So "Krea 2 Edit not working" is a pipeline fact, not a model fact: there is no edit graph to run — which matches "samples look good" (t2i fine) next to "not working" (edit impossible).

Candidates eliminated with current evidence: (1) substitutor coercion — `WHOLE_PLACEHOLDER_RE` at `src/generation/workflow-substitutor.ts:53`, whole-string match `:252`; (2) LoRA node-id NaN — `allocateNodeId` called at `src/generation/lora/discovery-comfyui.ts:254`. (3) environment: not eliminated live; unnecessary as primary explanation given the static finding.

Remainder: live reproduction from a clean state with exact ComfyUI error (needs running ComfyUI + weights; `TASK-reference-capability-probe-runtime.md` / template ticket); corrected epic status lines naming the missing edit graph (epics outside lane D owned set — suggested: "Krea 2 Edit | No edit graph shipped (`krea2-v1.json` is t2i-only; `krea2-edit.json` absent) — pipeline gap, not a model failure"); full check at finalize.
