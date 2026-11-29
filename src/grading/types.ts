/**
 * Данные вопроса, нужные для оценивания, и структуры результата.
 *
 * Типы вопросов здесь структурные: им удовлетворяют и классы модели
 * (`MultiChoice`, `Numerical`…), и обычные объекты, например разобранные из
 * JSON. Поэтому оценивать можно вопрос, сохранённый как JSON-данные.
 */

import type { GradeState } from "./states.js";

export interface TextData {
  text: string;
  format: number;
}

export interface AnswerData {
  text: TextData;
  fraction: number;
  feedback: TextData;
}

export interface NumericalAnswerData extends AnswerData {
  tolerance: number;
}

export interface CalculatedAnswerData extends NumericalAnswerData {
  toleranceType: number;
  correctAnswerFormat: number;
  correctAnswerLength: number;
}

export interface HintData {
  text: TextData;
  showNumberCorrect: boolean;
  clearWrong: boolean;
}

export interface CombinedFeedbackData {
  correct: TextData;
  partiallyCorrect: TextData;
  incorrect: TextData;
  showNumberCorrect: boolean;
}

export interface UnitData {
  name: string;
  multiplier: number;
}

interface QuestionData {
  name: string;
  questionText: TextData;
  generalFeedback: TextData;
  defaultGrade: number;
  penalty: number;
  hints: readonly HintData[];
}

interface UnitOptions {
  units: readonly UnitData[];
  unitGradingType: number;
  unitPenalty?: number | undefined;
  showUnits: number;
  unitsLeft: boolean;
}

export interface TrueFalseData extends QuestionData {
  qtype: "truefalse";
  correct: boolean;
  feedbackTrue: TextData;
  feedbackFalse: TextData;
}

export interface MultiChoiceData extends QuestionData {
  qtype: "multichoice";
  single: boolean;
  answers: readonly AnswerData[];
  combinedFeedback: CombinedFeedbackData;
}

export interface ShortAnswerData extends QuestionData {
  qtype: "shortanswer";
  useCase: boolean;
  answers: readonly AnswerData[];
}

export interface NumericalData extends QuestionData, UnitOptions {
  qtype: "numerical";
  answers: readonly NumericalAnswerData[];
}

export interface MatchingData extends QuestionData {
  qtype: "match";
  subquestions: readonly { text: TextData; answer: string }[];
  combinedFeedback: CombinedFeedbackData;
}

export interface EssayData extends QuestionData {
  qtype: "essay";
  responseFormat: string;
  responseRequired: boolean;
  minWordLimit?: number | undefined;
  maxWordLimit?: number | undefined;
  attachmentsRequired: number;
}

export interface DescriptionData extends QuestionData {
  qtype: "description";
}

export interface ClozeData extends QuestionData {
  qtype: "multianswer";
}

export interface DatasetData {
  name: string;
  items: readonly { number: number; value: string }[];
}

export interface CalculatedData extends QuestionData, UnitOptions {
  qtype: "calculated" | "calculatedsimple" | "calculatedmulti";
  single: boolean;
  answers: readonly CalculatedAnswerData[];
  combinedFeedback: CombinedFeedbackData;
  datasetDefinitions: readonly DatasetData[];
}

/** Вопрос, который можно оценить. */
export type GradableQuestion =
  | TrueFalseData
  | MultiChoiceData
  | ShortAnswerData
  | NumericalData
  | MatchingData
  | EssayData
  | DescriptionData
  | ClozeData
  | CalculatedData;

// -- ответ --------------------------------------------------------------------

/**
 * Ответ на numerical/calculated, когда единица выбирается отдельно
 * (`showUnits` = `MultipleChoice` или `Dropdown`).
 */
export interface NumericalResponse {
  answer: string;
  unit?: string | null | undefined;
}

/**
 * Ответ студента. Форма зависит от типа вопроса, все индексы — с нуля:
 *
 * - `truefalse` — `boolean`;
 * - `multichoice`/`calculatedmulti` с `single` — индекс в `answers`;
 *   без `single` — массив (или `Set`) индексов;
 * - `shortanswer`, `essay` — строка;
 * - `numerical`/`calculated*` — строка (`"12,5 cm"`) или {@link NumericalResponse};
 * - `match` — `{индекс в subquestions: индекс в matchChoices(q)}`
 *   (вместо индекса варианта можно передать его текст);
 * - `multianswer` — `{индекс подвопроса: ответ}` или массив ответов;
 * - `null`/`undefined` — ответа нет.
 */
export type Response =
  | boolean
  | number
  | string
  | NumericalResponse
  | readonly number[]
  | ReadonlySet<number>
  | Readonly<Record<number, unknown>>
  | readonly unknown[]
  | null
  | undefined;

/** Региональные настройки Moodle (`langconfig`) для разбора чисел. */
export interface GradingOptions {
  decsep?: string;
  thousandssep?: string;
}

// -- результат ----------------------------------------------------------------

/** Почему ответ неполон. Значения — идентификаторы строк Moodle. */
export const ValidationError = {
  EnterAnswer: "pleaseenterananswer",
  SelectAnswer: "pleaseselectananswer",
  SelectAtLeastOne: "pleaseselectatleastoneanswer",
  AnswerAllParts: "pleaseananswerallparts",
  InvalidNumber: "invalidnumber",
  InvalidNumberNoUnit: "invalidnumbernounit",
  UnitNotSelected: "unitnotselected",
  ThousandsSeparator: "pleaseenteranswerwithoutthousandssep",
  MinWordLimit: "minwordlimitboundary",
  MaxWordLimit: "maxwordlimitboundary",
} as const;

export type ValidationError =
  (typeof ValidationError)[keyof typeof ValidationError];

export interface Feedback {
  /** Отзывы выбранных или совпавших вариантов ответа. */
  specific: TextData[];
  /** Комбинированный отзыв за верный / частично верный / неверный ответ. */
  combined: TextData | null;
  /** «Верно n из m» — если вопрос это показывает и ответ частично верен. */
  numPartsRight: [number, number] | null;
  /** Общий отзыв к вопросу. */
  general: TextData;
  /** Подсказка для следующей попытки (только в Attempt). */
  hint: HintData | null;
  /** Текст правильного ответа, как в строке «Правильный ответ: …». */
  rightAnswer: string | null;
}

/** Оценка части ответа: выбранного варианта, пары или подвопроса cloze. */
export interface PartResult {
  index: number;
  state: GradeState;
  feedback: TextData | null;
  /** Полный результат подвопроса — только для cloze. */
  result: GradeResult | null;
}

export interface GradeResult {
  state: GradeState;
  /**
   * Доля балла 0..1 (у multichoice с одним ответом бывает < 0).
   * `null` — ответа нет, нужна ручная проверка или вопрос без оценки.
   */
  fraction: number | null;
  /** Балл: `fraction × maxMark`. */
  mark: number | null;
  maxMark: number;
  /** Ответ полон (иначе см. `validationError`). */
  complete: boolean;
  validationError: ValidationError | null;
  /** Вариант ответа, с которым совпал ответ (shortanswer, numerical, calculated). */
  matched: AnswerData | null;
  feedback: Feedback;
  parts: PartResult[];
}
