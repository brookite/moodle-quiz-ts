#!/usr/bin/env node
import { extname } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { GiftReader, GiftWriter } from "./gift-format.js";
import {
  checkAnswerKey,
  grade,
  type GradableQuestion,
  type GradeResult,
} from "./grading/index.js";
import { Category, Quiz, type AnyQuestion } from "./model.js";
import { dumpXml, XmlReader } from "./xml-format.js";

type Format = "xml" | "gift";

class UsageError extends Error {}

/** Options that take a value (the next argument). */
const valued = [
  "--from",
  "--to",
  "--question",
  "-q",
  "--response",
  "-r",
  "--variant",
  "--max-mark",
  "--decsep",
  "--thousandssep",
];

function usage(): never {
  console.error(`Usage:
  moodle-quiz convert <input> [output] [--from xml|gift] [--to xml|gift] [--no-strict]
  moodle-quiz info <input> [--from xml|gift] [--list] [--no-strict]
  moodle-quiz grade <input> --question <name|idnumber|#N> [--response <answer>]
                    [--variant <N|json>] [--max-mark <n>] [--decsep ,] [--thousandssep " "] [--json]
  moodle-quiz grade <input> --check [--question <name|idnumber|#N>] [--json]

The response is JSON (0, [0,2], {"0":1}, true, {"answer":"1.25","unit":"m"})
or, for text answers, a plain string.`);
  throw new UsageError("Invalid command line");
}

function option(args: string[], ...names: string[]): string | undefined {
  for (const name of names) {
    const index = args.indexOf(name);
    if (index >= 0) return args[index + 1];
  }
  return undefined;
}

function formatFor(path: string, explicit?: string): Format {
  if (explicit === "xml" || explicit === "gift") return explicit;
  const extension = extname(path).toLowerCase();
  if (extension === ".xml") return "xml";
  if (extension === ".gift" || extension === ".txt") return "gift";
  throw new Error(
    `Cannot infer format from ${JSON.stringify(path)}; use --from or --to`,
  );
}

function parse(
  source: string,
  format: Format,
  strict: boolean,
): { quiz: Quiz; warnings: string[] } {
  const reader =
    format === "xml" ? new XmlReader({ strict }) : new GiftReader({ strict });
  return { quiz: reader.parse(source), warnings: reader.errors };
}

// -- grading ----------------------------------------------------------------

type Real = Exclude<AnyQuestion, Category>;

function findQuestion(quiz: Quiz, key: string): Real {
  const questions = quiz.realQuestions();
  if (/^#\d+$/.test(key)) {
    const found = questions[Number(key.slice(1)) - 1];
    if (!found)
      throw new Error(
        `The file has ${questions.length} questions, there is no ${key}`,
      );
    return found;
  }
  let found = questions.filter((q) => q.name === key || q.idNumber === key);
  if (!found.length)
    found = questions.filter((q) =>
      q.name.toLowerCase().includes(key.toLowerCase()),
    );
  if (found.length !== 1)
    throw new Error(
      found.length
        ? `Several questions match ${JSON.stringify(key)}: ${found
            .slice(0, 5)
            .map((q) => JSON.stringify(q.name))
            .join(", ")}`
        : `Question ${JSON.stringify(key)} not found`,
    );
  return found[0]!;
}

const textual = new Set([
  "shortanswer",
  "essay",
  "numerical",
  "calculated",
  "calculatedsimple",
]);

function parseResponse(question: Real, raw: string | undefined): unknown {
  if (raw === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (
    textual.has(question.qtype) &&
    typeof value !== "string" &&
    !(value && typeof value === "object")
  )
    return raw;
  return value;
}

function resultToJson(result: GradeResult) {
  const { feedback } = result;
  return {
    state: result.state,
    fraction: result.fraction,
    mark: result.mark,
    maxMark: result.maxMark,
    complete: result.complete,
    validationError: result.validationError,
    feedback: {
      specific: feedback.specific.map((t) => t.text),
      combined: feedback.combined?.text ?? null,
      numPartsRight: feedback.numPartsRight,
      general: feedback.general.text,
      rightAnswer: feedback.rightAnswer,
    },
    parts: result.parts.map((p) => ({
      index: p.index,
      state: p.state,
      feedback: p.feedback?.text ?? null,
    })),
  };
}

function gradeCommand(quiz: Quiz, args: string[]): void {
  const options = {
    decsep: option(args, "--decsep") ?? ".",
    thousandssep: option(args, "--thousandssep") ?? ",",
  };
  const key = option(args, "--question", "-q");
  const json = args.includes("--json");

  if (args.includes("--check")) {
    const selected = key ? findQuestion(quiz, key) : undefined;
    const report = quiz
      .realQuestions()
      .map((question, index) => ({ number: index + 1, question }))
      .filter(({ question }) => !selected || question === selected)
      .map(({ number, question }) => ({
        number,
        name: question.name,
        qtype: question.qtype,
        problems: checkAnswerKey(question as GradableQuestion, options),
      }));
    const problems = report.flatMap((item) => item.problems);
    if (json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const item of report)
        for (const problem of item.problems)
          console.log(
            `#${item.number} [${item.qtype}] ${item.name}: ${problem.severity}: ${problem.message}`,
          );
      console.error(
        `Checked: ${report.length}; errors: ${problems.filter((p) => p.severity === "error").length}; ` +
          `warnings: ${problems.filter((p) => p.severity === "warning").length}`,
      );
    }
    if (problems.some((p) => p.severity === "error")) process.exitCode = 1;
    return;
  }

  if (!key) usage();
  const question = findQuestion(quiz, key);
  const variantText = option(args, "--variant");
  const maxMark = option(args, "--max-mark");
  const result = grade(
    question as GradableQuestion,
    parseResponse(question, option(args, "--response", "-r")) as never,
    {
      ...options,
      ...(variantText
        ? {
            variant: /^\d+$/.test(variantText)
              ? Number(variantText)
              : JSON.parse(variantText),
          }
        : {}),
      ...(maxMark ? { maxMark: Number(maxMark) } : {}),
    },
  );
  const data = resultToJson(result);
  if (json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const mark =
    result.mark === null ? "-" : `${result.mark} of ${result.maxMark}`;
  console.log(`Question: [${question.qtype}] ${question.name}`);
  console.log(`State: ${data.state}; mark: ${mark}`);
  if (data.validationError) console.log(`Incomplete: ${data.validationError}`);
  for (const text of data.feedback.specific) console.log(`Feedback: ${text}`);
  if (data.feedback.combined)
    console.log(`Combined feedback: ${data.feedback.combined}`);
  if (data.feedback.numPartsRight)
    console.log(
      `Parts right: ${data.feedback.numPartsRight[0]} of ${data.feedback.numPartsRight[1]}`,
    );
  for (const part of data.parts)
    console.log(
      `  part ${part.index}: ${part.state}${part.feedback ? ` - ${part.feedback}` : ""}`,
    );
  if (data.feedback.rightAnswer !== null)
    console.log(`Right answer: ${data.feedback.rightAnswer}`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.shift();
  if (command !== "convert" && command !== "info" && command !== "grade")
    usage();
  const positional = args.filter(
    (value, index) =>
      !value.startsWith("-") && !valued.includes(args[index - 1] ?? ""),
  );
  const input = positional[0];
  if (!input) usage();
  const strict = !args.includes("--no-strict");
  const sourceFormat = formatFor(input, option(args, "--from"));
  const { quiz, warnings } = parse(
    await readFile(input, "utf8"),
    sourceFormat,
    strict,
  );
  for (const warning of warnings) console.error(`warning: ${warning}`);

  if (command === "grade") {
    gradeCommand(quiz, args);
    return;
  }

  if (command === "info") {
    const counts = new Map<string, number>();
    for (const question of quiz)
      counts.set(question.qtype, (counts.get(question.qtype) ?? 0) + 1);
    console.log(`Questions: ${quiz.realQuestions().length}`);
    console.log(`Entries: ${quiz.length}`);
    for (const [type, count] of [...counts].sort())
      console.log(`${type}: ${count}`);
    if (args.includes("--list"))
      for (const question of quiz)
        console.log(
          `${question.qtype}\t${question.name || ("category" in question ? question.category : "")}`,
        );
    return;
  }

  const output = positional[1];
  const targetFormat = output
    ? formatFor(output, option(args, "--to"))
    : formatFor(
        sourceFormat === "xml" ? "output.gift" : "output.xml",
        option(args, "--to"),
      );
  let rendered: string;
  if (targetFormat === "xml") rendered = dumpXml(quiz);
  else {
    const writer = new GiftWriter({ strict });
    rendered = writer.dump(quiz);
    for (const warning of writer.skipped) console.error(`warning: ${warning}`);
  }
  if (output) await writeFile(output, rendered, "utf8");
  else process.stdout.write(rendered);
}

main().catch((error: unknown) => {
  if (error instanceof UsageError) process.exitCode = 2;
  else {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});
