// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG eval harness CLI (`bun run eval:rag`, F7).
 *
 * Runs the deterministic lexical retriever over the shipped synthetic
 * known-answer fixtures, or over an operator real-pair directory
 * (`--pairs <dir>` with chunks.jsonl/questions.jsonl, or the
 * `RAG_EVAL_PAIRS` env) when given. Prints hit@1/hit@3/MRR/recall@5.
 *
 * Exit codes: 0 = pass or advisory drop, 1 = hard regression (RQ-4:
 * hit@3/MRR drop > 0.05 with >=20 real pairs), 2 = harness error.
 * `--record-baseline` rewrites the baseline JSON from the current run.
 * The baseline path defaults to `baseline.json` beside this module and
 * can be overridden with `--baseline <path>` / `RAG_EVAL_BASELINE`.
 */
import { join, } from "node:path";
import { flag, object, option, runScript, string, withDefault, } from "../../cli/parser";
import { safeJsonStringify, } from "../../utils";
import {
  compareToBaseline,
  createLexicalRetriever,
  parseBaseline,
  toBaseline,
} from "./baseline";
import { loadKnownAnswerFixtures, toGoldenSuite, } from "./known-answer";
import { runSuite, summarizeRun, } from "./runner";

const DEFAULT_BASELINE_PATH = join(import.meta.dir, "baseline.json",);

const parser = object({
  recordBaseline: withDefault(flag("--record-baseline",), false,),
  pairs: withDefault(option("--pairs", string(),), "",),
  baseline: withDefault(option("--baseline", string(),), "",),
},);

/** Print one contract line (stdout is the CLI's report surface). */
function print(line: string,): void {
  process.stdout.write(`${line}\n`,);
}

/** CLI entry point. Failures map to exit codes 1 (hard regression) / 2 (harness). */
async function main(): Promise<void> {
  const { recordBaseline, pairs, baseline, } = runScript(parser, {
    programName: "eval:rag",
    brief: "Run the RAG known-answer eval over the lexical retriever and compare vs the recorded baseline.",
    help: "option",
  },);

  try {
    const pairsDir = pairs || process.env.RAG_EVAL_PAIRS || "";
    const baselinePath = baseline || process.env.RAG_EVAL_BASELINE || DEFAULT_BASELINE_PATH;
    const kind = pairsDir === "" ? "synthetic" : "real";
    const fixtures = pairsDir === ""
      ? loadKnownAnswerFixtures()
      : loadKnownAnswerFixtures(pairsDir,);

    const suite = toGoldenSuite(fixtures,);
    const results = await runSuite(suite, createLexicalRetriever(fixtures.chunks,),);
    const summary = summarizeRun(results,);

    print(
      `rag-eval kind=${kind} pairs=${summary.queries} hitAt1=${summary.hitAt1.toFixed(4,)} ` +
        `hitAt3=${summary.hitAt3.toFixed(4,)} mrr=${summary.mrr.toFixed(4,)} recallAt5=${
          summary.recallAt5.toFixed(4,)
        }`,
    );

    if (recordBaseline) {
      const serialized = safeJsonStringify(toBaseline(summary, kind,), 2,);
      const text = serialized.ok ? serialized.value : "{}";
      await Bun.write(baselinePath, `${text}\n`,);
      print(`rag-eval baseline recorded at ${baselinePath}`,);
      return;
    }

    const baselineFile = Bun.file(baselinePath,);
    if (!(await baselineFile.exists())) {
      print("rag-eval no baseline found; run with --record-baseline to record one (advisory)",);
      return;
    }

    const recorded = parseBaseline(await baselineFile.text(),);
    const comparison = compareToBaseline(summary, recorded, kind,);
    print(
      `rag-eval vs baseline (${recorded.kind}, pairs=${recorded.pairs}, recordedAt=${recorded.recordedAt}): ` +
        `hitAt3Drop=${comparison.hitAt3Drop.toFixed(4,)} mrrDrop=${comparison.mrrDrop.toFixed(4,)} ` +
        `hard=${comparison.hard} verdict=${comparison.verdict}`,
    );

    if (comparison.failed) {
      process.exitCode = 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    process.stderr.write(`rag-eval harness error: ${message}\n`,);
    process.exitCode = 2;
  }
}

await main();
