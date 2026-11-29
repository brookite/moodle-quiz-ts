/** Проверка ключа ответов: как Moodle на самом деле оценит заложенные ответы. */

import { extractCloze, validateCloze } from "../cloze.js";
import { FormulaError } from "../errors.js";
import { grade } from "./api.js";
import {
  instantiate,
  numVariants,
  type CalculatedVariant,
} from "./calculated.js";
import {
  NumericalDefinition,
  ShortAnswerDefinition,
  answerWithin,
  makeDefinition,
} from "./definitions.js";
import { toleranceInterval } from "./numbers.js";
import { trim } from "./primitives.js";
import { GradeState } from "./states.js";
import { cleanResponse } from "./text.js";
import type {
  CalculatedData,
  GradableQuestion,
  GradingOptions,
} from "./types.js";

export interface KeyProblem {
  /**
   * `error` — вопрос нельзя решить на полный балл; `warning` — часть ответов
   * не работает так, как задумано.
   */
  severity: "error" | "warning";
  code:
    | "NO_FULL_CREDIT"
    | "CORRECT_NOT_FULL"
    | "ROUNDED_OUTSIDE_TOLERANCE"
    | "SHADOWED_ANSWER"
    | "FORMULA_ERROR"
    | "CLOZE_INVALID";
  message: string;
}

const unescapedStar = /(?<!\\)\*/;

function percent(fraction: number | null): string {
  return fraction === null ? "—" : `${formatPercent(fraction * 100)}%`;
}

/** Как `f"{x:g}"`: до 6 значащих цифр, без лишних нулей. */
function formatPercent(value: number): string {
  return String(Number(value.toPrecision(6)));
}

/**
 * Ошибки ключа ответов вопроса:
 *
 * - правильный ответ должен получать полный балл;
 * - вариант shortanswer/numerical не должен перекрываться более ранним
 *   вариантом — Moodle засчитывает первый совпавший;
 * - формулы calculated должны вычисляться на всех элементах набора данных;
 * - cloze должен разбираться без ошибок.
 */
export function checkAnswerKey(
  question: GradableQuestion | { qtype: "category" },
  options: GradingOptions = {},
): KeyProblem[] {
  if (
    question.qtype === "category" ||
    question.qtype === "description" ||
    question.qtype === "essay"
  )
    return [];
  if (question.qtype === "multianswer") {
    const problems = validateCloze(
      extractCloze(question.questionText.text)[1],
    ).map((message): KeyProblem => ({
      severity: "error",
      code: "CLOZE_INVALID",
      message,
    }));
    if (problems.length) return problems;
  }
  if (
    question.qtype === "calculated" ||
    question.qtype === "calculatedsimple" ||
    question.qtype === "calculatedmulti"
  )
    return checkCalculated(question, options);
  return checkVariant(question, null, options);
}

function checkCalculated(
  question: CalculatedData,
  options: GradingOptions,
): KeyProblem[] {
  const problems: KeyProblem[] = [];
  for (let number = 1; number <= numVariants(question); number += 1) {
    let variant: CalculatedVariant;
    try {
      variant = instantiate(question, number, options.decsep ?? ".");
    } catch (error) {
      if (error instanceof FormulaError || error instanceof RangeError) {
        problems.push({
          severity: "error",
          code: "FORMULA_ERROR",
          message: `Вариант ${number}: ${error.message}`,
        });
        continue;
      }
      throw error;
    }
    for (const problem of checkVariant(question, variant, options))
      problems.push({
        ...problem,
        message: `Вариант ${number}: ${problem.message}`,
      });
  }
  return problems;
}

function checkVariant(
  question: GradableQuestion,
  variant: CalculatedVariant | null,
  options: GradingOptions,
): KeyProblem[] {
  const definition = makeDefinition(question, { variant, options });
  const correct = definition.correctResponse();
  const empty =
    correct === null ||
    ((correct instanceof Set || correct instanceof Map) && correct.size === 0);
  if (empty)
    return [
      {
        severity: "error",
        code: "NO_FULL_CREDIT",
        message: "Нет ответа, который получает полный балл",
      },
    ];

  const problems: KeyProblem[] = [];
  const result = grade(question, correct as never, { ...options, variant });
  const shown = definition.summarise(definition.normalize(correct));
  if (result.state === GradeState.GaveUp) {
    // Правильный ответ — «*»: его нельзя ввести буквально.
  } else if (result.state !== GradeState.GradedRight && variant) {
    problems.push({
      severity: "warning",
      code: "ROUNDED_OUTSIDE_TOLERANCE",
      message:
        `Показанный правильный ответ «${shown}» (округлён по correctanswerlength) ` +
        `получает ${percent(result.fraction)}: он не попадает в допуск`,
    });
  } else if (result.state !== GradeState.GradedRight) {
    problems.push({
      severity: "error",
      code: "CORRECT_NOT_FULL",
      message: `Правильный ответ «${shown}» получает ${percent(result.fraction)}, а не 100%`,
    });
  }

  if (definition instanceof ShortAnswerDefinition)
    problems.push(...shadowedShortAnswers(definition));
  else if (definition instanceof NumericalDefinition)
    problems.push(...shadowedNumerical(definition));
  return problems;
}

function shadowedShortAnswers(definition: ShortAnswerDefinition): KeyProblem[] {
  const problems: KeyProblem[] = [];
  for (const answer of definition.question.answers) {
    // Проверяем только буквальные ответы: для шаблона со «*» нет одного образца.
    if (unescapedStar.test(answer.text.text) || !trim(answer.text.text))
      continue;
    const matched = definition.matchingAnswer(cleanResponse(answer.text.text));
    if (matched && matched !== answer && matched.fraction !== answer.fraction) {
      problems.push({
        severity: "warning",
        code: "SHADOWED_ANSWER",
        message:
          `Ответ «${answer.text.text}» (${percent(answer.fraction)}) не засчитывается: ` +
          `раньше совпадает «${matched.text.text}» (${percent(matched.fraction)})`,
      });
    }
  }
  return problems;
}

function shadowedNumerical(definition: NumericalDefinition): KeyProblem[] {
  const problems: KeyProblem[] = [];
  definition.answers.forEach((candidate, position) => {
    if (typeof candidate.value !== "number") return;
    const [low, high] = toleranceInterval(
      candidate.value,
      candidate.tolerance,
      candidate.toleranceType,
    );
    // Вариант не работает, только если весь его интервал уже покрыт одним из
    // более ранних (более широкий интервал позже — обычный приём).
    const matched = definition.answers
      .slice(0, position)
      .find(
        (earlier) => answerWithin(earlier, low) && answerWithin(earlier, high),
      );
    if (matched && matched.answer.fraction !== candidate.answer.fraction) {
      problems.push({
        severity: "warning",
        code: "SHADOWED_ANSWER",
        message:
          `Ответ ${candidate.display} (${percent(candidate.answer.fraction)}) не засчитывается: ` +
          `раньше совпадает ${matched.display} (${percent(matched.answer.fraction)})`,
      });
    }
  });
  return problems;
}
