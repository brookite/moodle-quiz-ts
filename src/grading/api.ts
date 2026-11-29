/** Публичные функции оценивания. */

import {
  makeDefinition,
  setResultBuilder,
  type Definition,
  type Variant,
} from "./definitions.js";
import { GradeState, feedbackClass } from "./states.js";
import type {
  GradableQuestion,
  GradeResult,
  GradingOptions,
  Response,
  TextData,
  ValidationError,
} from "./types.js";

export interface GradeOptions extends GradingOptions {
  /**
   * Для calculated — номер элемента набора данных (по умолчанию 1), явные
   * значения переменных или готовый `CalculatedVariant`.
   */
  variant?: Variant;
  /** Максимальный балл; по умолчанию `question.defaultGrade`. */
  maxMark?: number;
}

function definitionFor(
  question: GradableQuestion,
  options: GradeOptions = {},
): Definition {
  return makeDefinition(question, { variant: options.variant, options });
}

/** Ответ во внутреннем виде → вид, который принимает {@link grade} (и удобен для JSON). */
export function toPublicResponse(value: unknown): unknown {
  if (value instanceof Set) return [...value].sort((a, b) => a - b);
  if (value instanceof Map)
    return Object.fromEntries(
      [...value].map(([k, v]) => [k, toPublicResponse(v)]),
    );
  if (Array.isArray(value))
    return Object.fromEntries(value.map((v, i) => [i, toPublicResponse(v)]));
  if (typeof value === "object" && value !== null && "answer" in value) {
    const { answer, unit } = value as { answer: string; unit: string | null };
    return unit === null ? answer : { answer, unit };
  }
  return value;
}

/** Оценка уже приведённого ответа и сборка отзыва. */
export function buildResult(
  definition: Definition,
  response: unknown,
  maxMark: number,
): GradeResult {
  const complete = definition.isComplete(response);
  const validationError = complete
    ? null
    : definition.validationError(response);
  const graded = definition.isGradable(response)
    ? definition.grade(response)
    : null;

  const state = graded ? graded.state : GradeState.GaveUp;
  const fraction = graded ? graded.fraction : null;

  let combined: TextData | null = null;
  const kind = feedbackClass(state);
  if (definition.combined && kind) {
    const text = definition.combined[kind];
    combined = text.text.trim() ? text : null;
  }

  const numPartsRight =
    state === GradeState.GradedPartial && definition.showNumberCorrect
      ? definition.numPartsRight(response)
      : null;

  return {
    state,
    fraction,
    mark: fraction === null ? null : fraction * maxMark,
    maxMark,
    complete,
    validationError,
    matched: graded?.matched ?? null,
    feedback: {
      specific: graded?.specific ?? [],
      combined,
      numPartsRight,
      general: definition.generalFeedback,
      hint: null,
      rightAnswer: definition.rightAnswerSummary(),
    },
    parts: graded?.parts ?? [],
  };
}

setResultBuilder(buildResult);

/**
 * Оценивает ответ так, как это сделал бы Moodle при завершении попытки.
 *
 * @param response ответ студента, форма зависит от типа вопроса (см. {@link Response}).
 * @throws TypeError тип вопроса не оценивается (категория) или ответ не той формы.
 * @throws RangeError индекс в ответе вне списка вариантов.
 */
export function grade(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): GradeResult {
  const definition = definitionFor(question, options);
  return buildResult(
    definition,
    definition.normalize(response),
    options.maxMark ?? question.defaultGrade,
  );
}

/** Ответ, получающий полный балл, — в той же форме, что принимает {@link grade}. */
export function correctResponse(
  question: GradableQuestion,
  options: GradeOptions = {},
): unknown {
  const correct = definitionFor(question, options).correctResponse();
  return correct === null ? null : toPublicResponse(correct);
}

/** Правильный ответ текстом, как в строке «Правильный ответ: …». */
export function rightAnswerSummary(
  question: GradableQuestion,
  options: GradeOptions = {},
): string | null {
  return definitionFor(question, options).rightAnswerSummary();
}

/** Ответ студента текстом. */
export function summariseResponse(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): string | null {
  const definition = definitionFor(question, options);
  return definition.summarise(definition.normalize(response));
}

/** В ответе есть что оценивать (иначе результат — `gaveup`). */
export function isGradableResponse(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): boolean {
  const definition = definitionFor(question, options);
  return definition.isGradable(definition.normalize(response));
}

export function isCompleteResponse(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): boolean {
  const definition = definitionFor(question, options);
  return definition.isComplete(definition.normalize(response));
}

/** Почему ответ неполон, или `null`. */
export function validationError(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): ValidationError | null {
  const definition = definitionFor(question, options);
  const normalized = definition.normalize(response);
  return definition.isComplete(normalized)
    ? null
    : definition.validationError(normalized);
}

/**
 * «Верно n из m» для вопросов из частей (multichoice с несколькими ответами,
 * match, cloze); `null` для остальных.
 */
export function numPartsRight(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): [number, number] | null {
  const definition = definitionFor(question, options);
  return definition.numPartsRight(definition.normalize(response));
}

/**
 * Ответ без неверных частей — так Moodle готовит повторную попытку после
 * подсказки с `clearWrong`.
 */
export function clearWrong(
  question: GradableQuestion,
  response: Response,
  options: GradeOptions = {},
): unknown {
  const definition = definitionFor(question, options);
  return toPublicResponse(
    definition.clearWrong(definition.normalize(response)),
  );
}

export function minFraction(
  question: GradableQuestion,
  options: GradeOptions = {},
): number {
  return definitionFor(question, options).minFraction();
}

export function maxFraction(
  question: GradableQuestion,
  options: GradeOptions = {},
): number {
  return definitionFor(question, options).maxFraction();
}
