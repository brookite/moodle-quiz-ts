/**
 * Оценивание ответов по правилам Moodle.
 *
 * Перенос логики `qtype_*_question::grade_response` и связанных с ней
 * методов Moodle 5.2: балл, состояние (верно / частично / неверно), отзывы и
 * правильный ответ — без сервера Moodle.
 *
 * Модуль не зависит от разбора XML, поэтому подходит для браузера:
 * `import { grade } from "moodle-quiz-ts/grading"`.
 */

export {
  buildResult,
  clearWrong,
  correctResponse,
  grade,
  isCompleteResponse,
  isGradableResponse,
  maxFraction,
  minFraction,
  numPartsRight,
  rightAnswerSummary,
  summariseResponse,
  toPublicResponse,
  validationError,
  type GradeOptions,
} from "./api.js";
export { Attempt, type AttemptOptions, type Try } from "./attempt.js";
export {
  datasetValues,
  instantiate,
  numVariants,
  type CalculatedVariant,
} from "./calculated.js";
export { checkAnswerKey, type KeyProblem } from "./checks.js";
export { matchChoices, type Variant } from "./definitions.js";
export {
  calculate,
  evaluateFormula,
  findFormulaErrors,
  findFormulaErrorsInText,
  formatFloat,
  FormulaError,
  replaceExpressionsInText,
  type Values,
} from "./formulas.js";
export {
  AnswerProcessor,
  isValidNumber,
  toleranceInterval,
  withinTolerance,
  type AppliedUnits,
} from "./numbers.js";
export { floatToText, roundHalfUp } from "./primitives.js";
export {
  GradeState,
  feedbackClass,
  isGraded,
  stateForFraction,
} from "./states.js";
export { compareStringWithWildcard, countWords } from "./text.js";
export { ValidationError } from "./types.js";
export type {
  AnswerData,
  CalculatedData,
  ClozeData,
  EssayData,
  Feedback,
  GradableQuestion,
  GradeResult,
  GradingOptions,
  MatchingData,
  MultiChoiceData,
  NumericalData,
  NumericalResponse,
  PartResult,
  Response,
  ShortAnswerData,
  TextData,
  TrueFalseData,
} from "./types.js";
export {
  extractCloze,
  validateCloze,
  ClozeLayout,
  type ClozeSubquestion,
} from "../cloze.js";
