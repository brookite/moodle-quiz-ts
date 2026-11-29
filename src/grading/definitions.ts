/**
 * Логика оценивания по типам вопросов.
 *
 * Каждый класс повторяет соответствующий `qtype_*_question` из Moodle:
 * полнота ответа, его оценка, правильный ответ и сводка. Ответы здесь уже
 * приведены к внутреннему виду методом {@link Definition.normalize}.
 */

import { extractCloze, type ClozeSubquestion } from "../cloze.js";
import { instantiate, type CalculatedVariant } from "./calculated.js";
import { formatFloat, type Values } from "./formulas.js";
import { AnswerProcessor, withinTolerance } from "./numbers.js";
import { floatToText, trim } from "./primitives.js";
import { GradeState, stateForFraction } from "./states.js";
import {
  cleanResponse,
  compareStringWithWildcard,
  countWords,
  htmlToText,
} from "./text.js";
import {
  ValidationError,
  type AnswerData,
  type CalculatedData,
  type ClozeData,
  type CombinedFeedbackData,
  type EssayData,
  type GradableQuestion,
  type GradeResult,
  type GradingOptions,
  type MatchingData,
  type NumericalData,
  type NumericalResponse,
  type PartResult,
  type ShortAnswerData,
  type TextData,
  type TrueFalseData,
} from "./types.js";

/** Константы `qtype_numerical::UNIT*` и `ShowUnits`. */
const UNIT_GRADED_OUT_OF_MARK = 1;
const UNIT_GRADED_OUT_OF_MAX = 2;
const SHOW_UNITS_TEXT_INPUT = 0;
const SHOW_UNITS_MULTIPLE_CHOICE = 1;
const SHOW_UNITS_DROPDOWN = 2;
const NOMINAL = 2;
const FORMAT_HTML = 1;
const FORMAT_PLAIN = 2;

/** Результат `grade_response`: доля, состояние и то, чем показать отзыв. */
export interface Grade {
  fraction: number | null;
  state: GradeState;
  matched?: AnswerData | null;
  specific?: TextData[];
  parts?: PartResult[];
}

function nonEmpty(text: TextData | null | undefined): TextData[] {
  return text && text.text.trim() ? [text] : [];
}

function checkIndex(
  value: unknown,
  valid: (index: number) => boolean,
  what: string,
): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError(
      `${what}: ожидался индекс (целое число), получено ${JSON.stringify(value)}`,
    );
  if (!valid(value))
    throw new RangeError(`${what}: индекс ${value} вне списка ответов`);
  return value;
}

function entriesOf(response: unknown, what: string): [number, unknown][] {
  if (response instanceof Map)
    return [...response.entries()] as [number, unknown][];
  if (
    typeof response !== "object" ||
    response === null ||
    Array.isArray(response)
  )
    throw new TypeError(
      `${what}: ожидался объект {индекс: значение}, получено ${JSON.stringify(response)}`,
    );
  return Object.entries(response).map(([key, value]) => [Number(key), value]);
}

/** Общая часть: `question_graded_automatically` в Moodle. */
export abstract class Definition {
  combined: CombinedFeedbackData | null = null;
  showNumberCorrect = false;

  constructor(
    readonly question: GradableQuestion,
    readonly generalFeedback: TextData,
  ) {}

  abstract normalize(response: unknown): unknown;
  abstract isComplete(response: unknown): boolean;
  abstract grade(response: unknown): Grade;

  isGradable(response: unknown): boolean {
    return this.isComplete(response);
  }

  validationError(_response: unknown): ValidationError | null {
    return null;
  }

  /** Ответ на полный балл во внутреннем виде; `null` — такого нет. */
  correctResponse(): unknown {
    return null;
  }

  summarise(_response: unknown): string | null {
    return null;
  }

  rightAnswerSummary(): string | null {
    const correct = this.correctResponse();
    if (correct === null || correct === undefined) return null;
    if (correct instanceof Set || correct instanceof Map) {
      if (!correct.size) return null;
    }
    return this.summarise(correct);
  }

  numPartsRight(_response: unknown): [number, number] | null {
    return null;
  }

  clearWrong(response: unknown): unknown {
    return response;
  }

  isSame(previous: unknown, current: unknown): boolean {
    return previous === current;
  }

  minFraction(): number {
    return 0;
  }

  maxFraction(): number {
    return 1;
  }
}

// -- truefalse ----------------------------------------------------------------

class TrueFalseDefinition extends Definition {
  declare readonly question: TrueFalseData;

  normalize(response: unknown): boolean | null {
    if (response === null || response === undefined) return null;
    if (typeof response === "boolean") return response;
    throw new TypeError(
      `Ответ на truefalse — boolean, получено ${JSON.stringify(response)}`,
    );
  }

  isComplete(response: boolean | null): boolean {
    return response !== null;
  }

  override validationError(response: boolean | null): ValidationError | null {
    return this.isGradable(response) ? null : ValidationError.SelectAnswer;
  }

  grade(response: boolean | null): Grade {
    const fraction = response === this.question.correct ? 1 : 0;
    const feedback = response
      ? this.question.feedbackTrue
      : this.question.feedbackFalse;
    return {
      fraction,
      state: stateForFraction(fraction),
      specific: nonEmpty(feedback),
    };
  }

  override correctResponse(): boolean {
    return this.question.correct;
  }

  override summarise(response: boolean | null): string | null {
    if (response === null) return null;
    return response ? "True" : "False";
  }
}

// -- multichoice (и calculatedmulti) -------------------------------------------

abstract class ChoiceDefinition extends Definition {
  readonly answers = new Map<number, AnswerData>();

  constructor(
    question: GradableQuestion,
    generalFeedback: TextData,
    answers: readonly AnswerData[],
    combined: CombinedFeedbackData | null,
  ) {
    super(question, generalFeedback);
    // Moodle не сохраняет варианты с пустым текстом.
    answers.forEach((answer, index) => {
      if (trim(answer.text.text) !== "") this.answers.set(index, answer);
    });
    this.combined = combined;
    this.showNumberCorrect = Boolean(combined?.showNumberCorrect);
  }

  protected text(index: number): string {
    const answer = this.answers.get(index)!;
    return htmlToText(answer.text.text, answer.text.format);
  }

  protected isAnswer = (index: number) => this.answers.has(index);
}

/** `qtype_multichoice_single_question`. */
class SingleChoiceDefinition extends ChoiceDefinition {
  normalize(response: unknown): number | null {
    if (response === null || response === undefined) return null;
    return checkIndex(response, this.isAnswer, "multichoice");
  }

  isComplete(response: number | null): boolean {
    return response !== null;
  }

  override validationError(response: number | null): ValidationError | null {
    return this.isGradable(response) ? null : ValidationError.SelectAnswer;
  }

  grade(response: number | null): Grade {
    if (response === null) return { fraction: 0, state: stateForFraction(0) };
    const answer = this.answers.get(response)!;
    const state = stateForFraction(answer.fraction);
    return {
      fraction: answer.fraction,
      state,
      matched: answer,
      specific: nonEmpty(answer.feedback),
      parts: [
        { index: response, state, feedback: answer.feedback, result: null },
      ],
    };
  }

  override correctResponse(): number | null {
    for (const [index, answer] of this.answers)
      if (stateForFraction(answer.fraction) === GradeState.GradedRight)
        return index;
    return null;
  }

  override summarise(response: number | null): string | null {
    return response === null ? null : this.text(response);
  }

  override minFraction(): number {
    return Math.min(0, ...[...this.answers.values()].map((a) => a.fraction));
  }
}

/** `qtype_multichoice_multi_question`. */
class MultiChoiceDefinition extends ChoiceDefinition {
  normalize(response: unknown): Set<number> {
    if (response === null || response === undefined) return new Set();
    if (!(response instanceof Set) && !Array.isArray(response))
      throw new TypeError(
        `Ответ на multichoice с несколькими ответами — массив индексов, получено ${JSON.stringify(response)}`,
      );
    return new Set(
      [...response].map((item) =>
        checkIndex(item, this.isAnswer, "multichoice"),
      ),
    );
  }

  isComplete(response: Set<number>): boolean {
    return response.size > 0;
  }

  override validationError(response: Set<number>): ValidationError | null {
    return this.isGradable(response) ? null : ValidationError.SelectAtLeastOne;
  }

  grade(response: Set<number>): Grade {
    let fraction = 0;
    const specific: TextData[] = [];
    const parts: PartResult[] = [];
    for (const [index, answer] of this.answers) {
      if (!response.has(index)) continue;
      fraction += answer.fraction;
      specific.push(...nonEmpty(answer.feedback));
      parts.push({
        index,
        state: stateForFraction(answer.fraction),
        feedback: answer.feedback,
        result: null,
      });
    }
    fraction = Math.min(Math.max(0, fraction), 1);
    return { fraction, state: stateForFraction(fraction), specific, parts };
  }

  private notIncorrect(index: number): boolean {
    return (
      stateForFraction(this.answers.get(index)!.fraction) !==
      GradeState.GradedWrong
    );
  }

  override numPartsRight(response: Set<number>): [number, number] {
    const right = [...response].filter((index) =>
      this.notIncorrect(index),
    ).length;
    return [right, this.answers.size];
  }

  override clearWrong(response: Set<number>): Set<number> {
    return new Set([...response].filter((index) => this.notIncorrect(index)));
  }

  override correctResponse(): Set<number> {
    return new Set(
      [...this.answers.keys()].filter((index) => this.notIncorrect(index)),
    );
  }

  override summarise(response: Set<number>): string | null {
    const chosen = [...this.answers.keys()]
      .filter((index) => response.has(index))
      .map((index) => this.text(index));
    return chosen.length ? chosen.join("; ") : null;
  }

  override isSame(previous: Set<number>, current: Set<number>): boolean {
    return (
      previous.size === current.size &&
      [...previous].every((index) => current.has(index))
    );
  }
}

// -- shortanswer --------------------------------------------------------------

/** `qtype_shortanswer_question`: засчитывается первый совпавший ответ. */
export class ShortAnswerDefinition extends Definition {
  declare readonly question: ShortAnswerData;

  normalize(response: unknown): string | null {
    if (response === null || response === undefined) return null;
    if (typeof response !== "string")
      throw new TypeError(
        `Ответ на shortanswer — строка, получено ${JSON.stringify(response)}`,
      );
    return trim(response);
  }

  isComplete(response: string | null): boolean {
    return response !== null && response !== "";
  }

  override validationError(response: string | null): ValidationError | null {
    return this.isGradable(response) ? null : ValidationError.EnterAnswer;
  }

  matchingAnswer(response: string | null): AnswerData | null {
    if (response === null) return null;
    return (
      this.question.answers.find((answer) =>
        compareStringWithWildcard(
          response,
          answer.text.text,
          !this.question.useCase,
        ),
      ) ?? null
    );
  }

  grade(response: string | null): Grade {
    const answer = this.matchingAnswer(response);
    if (!answer) return { fraction: 0, state: GradeState.GradedWrong };
    return {
      fraction: answer.fraction,
      state: stateForFraction(answer.fraction),
      matched: answer,
      specific: nonEmpty(answer.feedback),
    };
  }

  override correctResponse(): string | null {
    const answer = this.question.answers.find(
      (a) => stateForFraction(a.fraction) === GradeState.GradedRight,
    );
    return answer ? cleanResponse(answer.text.text) : null;
  }

  override summarise(response: string | null): string | null {
    return response;
  }
}

// -- numerical (и calculated) ---------------------------------------------------

const ANY = "*";

export interface NumericAnswer {
  answer: AnswerData;
  /** Число, `"*"` или `null` (ответ не разобран). */
  value: number | "*" | null;
  tolerance: number;
  toleranceType: number;
  /** Правильный ответ для показа (с десятичным разделителем из настроек). */
  display: string;
  /**
   * Запись, к которой дописывается единица, когда она вводится в том же поле.
   * У numerical Moodle берёт исходную запись числа, у calculated — `display`.
   */
  withUnit: string;
}

export function answerWithin(answer: NumericAnswer, value: number): boolean {
  if (answer.value === ANY) return true;
  if (answer.value === null) return false;
  return withinTolerance(
    answer.value,
    answer.tolerance,
    value,
    answer.toleranceType,
  );
}

interface NormalizedNumerical {
  answer: string;
  unit: string | null;
}

/** `qtype_numerical_question`. */
export class NumericalDefinition extends Definition {
  readonly unitDisplay: number;
  readonly unitGradingType: number;
  readonly unitPenalty: number;
  readonly ap: AnswerProcessor;

  constructor(
    question: NumericalData | CalculatedData,
    generalFeedback: TextData,
    readonly answers: NumericAnswer[],
    options: Required<GradingOptions>,
  ) {
    super(question, generalFeedback);
    this.unitDisplay = Number(question.showUnits);
    this.unitGradingType = question.unitGradingType;
    this.unitPenalty = question.unitPenalty ?? 0.1;
    this.ap = new AnswerProcessor(
      question.units,
      question.unitsLeft,
      options.decsep,
      options.thousandssep,
    );
  }

  get separateUnit(): boolean {
    return (
      this.unitDisplay === SHOW_UNITS_MULTIPLE_CHOICE ||
      this.unitDisplay === SHOW_UNITS_DROPDOWN
    );
  }

  normalize(response: unknown): NormalizedNumerical {
    if (response === null || response === undefined)
      return { answer: "", unit: null };
    if (typeof response === "number")
      return { answer: String(response), unit: null };
    if (typeof response === "string")
      return { answer: trim(response), unit: null };
    if (typeof response === "object" && "answer" in response) {
      const { answer, unit } = response as NumericalResponse;
      return {
        answer: trim(String(answer)),
        unit: unit == null ? null : trim(unit),
      };
    }
    throw new TypeError(
      `Ответ на numerical — строка или {answer, unit}, получено ${JSON.stringify(response)}`,
    );
  }

  override isGradable(response: NormalizedNumerical): boolean {
    return response.answer !== "";
  }

  private unitProblem(response: NormalizedNumerical): ValidationError | null {
    const [value, unit] = this.ap.applyUnits(response.answer);
    if (value === null) return ValidationError.InvalidNumber;
    if (
      this.unitDisplay !== SHOW_UNITS_TEXT_INPUT &&
      unit !== null &&
      unit !== "" &&
      unit !== "0"
    )
      return ValidationError.InvalidNumberNoUnit;
    if (
      this.separateUnit &&
      (response.unit === null || response.unit === "" || response.unit === "0")
    )
      return ValidationError.UnitNotSelected;
    if (this.ap.containsThousandsSeparator(response.answer))
      return ValidationError.ThousandsSeparator;
    return null;
  }

  isComplete(response: NormalizedNumerical): boolean {
    return this.isGradable(response) && this.unitProblem(response) === null;
  }

  override validationError(
    response: NormalizedNumerical,
  ): ValidationError | null {
    if (!this.isGradable(response)) return ValidationError.EnterAnswer;
    return this.unitProblem(response);
  }

  matchingAnswer(
    value: number | null,
    multiplier: number | null,
  ): NumericAnswer | null {
    if (value === null) return null;
    const scaled = multiplier !== null ? value * multiplier : value;
    return (
      this.answers.find(
        (a) => answerWithin(a, scaled) || answerWithin(a, value),
      ) ?? null
    );
  }

  applyUnitPenalty(fraction: number, unitIsRight: boolean): number {
    if (unitIsRight) return fraction;
    if (this.unitGradingType === UNIT_GRADED_OUT_OF_MARK)
      fraction -= this.unitPenalty * fraction;
    else if (this.unitGradingType === UNIT_GRADED_OUT_OF_MAX)
      fraction -= this.unitPenalty;
    return Math.max(fraction, 0);
  }

  grade(response: NormalizedNumerical): Grade {
    const selected = this.separateUnit ? (response.unit ?? "") : null;
    const [value, , multiplier] = this.ap.applyUnits(response.answer, selected);
    const answer = this.matchingAnswer(value, multiplier);
    if (!answer || value === null)
      return { fraction: 0, state: GradeState.GradedWrong };
    const unitIsRight =
      multiplier !== null && answerWithin(answer, multiplier * value);
    const fraction = this.applyUnitPenalty(answer.answer.fraction, unitIsRight);
    return {
      fraction,
      state: stateForFraction(fraction),
      matched: answer.answer,
      specific: nonEmpty(answer.answer.feedback),
    };
  }

  correctAnswer(): NumericAnswer | null {
    return (
      this.answers.find(
        (a) => stateForFraction(a.answer.fraction) === GradeState.GradedRight,
      ) ?? null
    );
  }

  override correctResponse(): NormalizedNumerical | null {
    const answer = this.correctAnswer();
    if (!answer) return null;
    if (this.separateUnit)
      return { answer: answer.display, unit: this.ap.defaultUnit() ?? null };
    if (this.unitDisplay === SHOW_UNITS_TEXT_INPUT)
      return { answer: this.ap.addUnit(answer.withUnit), unit: null };
    return { answer: answer.display, unit: null };
  }

  override summarise(response: unknown): string | null {
    const normalized = this.normalize(response);
    if (normalized.answer === "" && normalized.unit === null) return null;
    let text = normalized.answer;
    if (this.separateUnit && normalized.unit)
      text = this.ap.addUnit(text, normalized.unit);
    return text;
  }

  override isSame(
    previous: NormalizedNumerical,
    current: NormalizedNumerical,
  ): boolean {
    return previous.answer === current.answer && previous.unit === current.unit;
  }
}

function numericalDefinition(
  question: NumericalData,
  generalFeedback: TextData,
  options: Required<GradingOptions>,
): NumericalDefinition {
  // При сохранении Moodle переводит ответ в число единицы по умолчанию.
  const ap = new AnswerProcessor(
    question.units,
    question.unitsLeft,
    options.decsep,
    options.thousandssep,
  );
  const answers: NumericAnswer[] = [];
  for (const answer of question.answers) {
    const text = trim(answer.text.text);
    if (text === "") continue;
    let value: number | "*" | null;
    let raw: string;
    if (text === ANY) {
      value = ANY;
      raw = ANY;
    } else {
      const [number, , multiplier] = ap.applyUnits(text);
      value =
        number !== null && multiplier !== null ? number * multiplier : number;
      raw = value !== null ? floatToText(value) : text;
    }
    answers.push({
      answer,
      value,
      tolerance: answer.tolerance,
      toleranceType: NOMINAL,
      display: raw.replaceAll(".", options.decsep),
      withUnit: raw,
    });
  }
  return new NumericalDefinition(question, generalFeedback, answers, options);
}

function calculatedDefinition(
  question: CalculatedData,
  variant: CalculatedVariant,
  options: Required<GradingOptions>,
): NumericalDefinition {
  const answers: NumericAnswer[] = [];
  variant.answers.forEach((answer, index) => {
    const text = trim(answer.text.text);
    if (text === "") return;
    const value = variant.answerValues[index] ?? null;
    const display =
      value === null
        ? text
        : formatFloat(
            value,
            answer.correctAnswerLength,
            answer.correctAnswerFormat,
            options.decsep,
          );
    answers.push({
      answer,
      value: value === null ? (text === ANY ? ANY : null) : value,
      tolerance: answer.tolerance,
      toleranceType: answer.toleranceType,
      display,
      withUnit: display,
    });
  });
  return new NumericalDefinition(
    question,
    variant.generalFeedback,
    answers,
    options,
  );
}

// -- match ----------------------------------------------------------------

/**
 * Варианты в выпадающих списках вопроса на соответствие — без повторов, в
 * порядке первого появления (дистракторы с пустым вопросом тоже входят).
 */
export function matchChoices(
  question: Pick<MatchingData, "subquestions">,
): string[] {
  return [...new Set(question.subquestions.map((sub) => sub.answer))];
}

/** `qtype_match_question`. Ответ — `{индекс подвопроса: индекс варианта}`. */
class MatchDefinition extends Definition {
  declare readonly question: MatchingData;
  readonly choices: string[];
  readonly stems: number[];
  readonly right = new Map<number, number>();

  constructor(question: MatchingData, generalFeedback: TextData) {
    super(question, generalFeedback);
    this.choices = matchChoices(question);
    this.stems = question.subquestions.flatMap((sub, index) =>
      sub.text.text !== "" ? [index] : [],
    );
    for (const stem of this.stems)
      this.right.set(
        stem,
        this.choices.indexOf(question.subquestions[stem]!.answer),
      );
    this.combined = question.combinedFeedback;
    this.showNumberCorrect = question.combinedFeedback.showNumberCorrect;
  }

  normalize(response: unknown): Map<number, number> {
    const result = new Map<number, number>();
    if (response === null || response === undefined) return result;
    for (const [stem, choice] of entriesOf(response, "match")) {
      checkIndex(stem, (i) => this.stems.includes(i), "match (подвопрос)");
      if (choice === null || choice === undefined) continue;
      let index = choice;
      if (typeof choice === "string") {
        index = this.choices.indexOf(choice);
        if (index === -1)
          throw new RangeError(`match: нет варианта ${JSON.stringify(choice)}`);
      }
      result.set(
        stem,
        checkIndex(
          index,
          (i) => i >= 0 && i < this.choices.length,
          "match (вариант)",
        ),
      );
    }
    return result;
  }

  isComplete(response: Map<number, number>): boolean {
    return this.stems.every((stem) => response.has(stem));
  }

  override isGradable(response: Map<number, number>): boolean {
    return response.size > 0;
  }

  override validationError(
    response: Map<number, number>,
  ): ValidationError | null {
    return this.isComplete(response) ? null : ValidationError.AnswerAllParts;
  }

  override numPartsRight(response: Map<number, number>): [number, number] {
    const right = this.stems.filter(
      (stem) => response.get(stem) === this.right.get(stem),
    ).length;
    return [right, this.stems.length];
  }

  grade(response: Map<number, number>): Grade {
    const [right, total] = this.numPartsRight(response);
    const fraction = total ? right / total : 0;
    const parts: PartResult[] = this.stems.map((stem) => ({
      index: stem,
      state: !response.has(stem)
        ? GradeState.GaveUp
        : response.get(stem) === this.right.get(stem)
          ? GradeState.GradedRight
          : GradeState.GradedWrong,
      feedback: null,
      result: null,
    }));
    return { fraction, state: stateForFraction(fraction), parts };
  }

  override clearWrong(response: Map<number, number>): Map<number, number> {
    return new Map(
      [...response].filter(([stem, choice]) => choice === this.right.get(stem)),
    );
  }

  override correctResponse(): Map<number, number> {
    return new Map(this.right);
  }

  override summarise(response: Map<number, number>): string | null {
    const pairs = this.stems
      .filter((stem) => response.has(stem))
      .map((stem) => {
        const text = this.question.subquestions[stem]!.text;
        return `${htmlToText(text.text, text.format)} -> ${this.choices[response.get(stem)!]}`;
      });
    return pairs.length ? pairs.join("; ") : null;
  }

  override isSame(
    previous: Map<number, number>,
    current: Map<number, number>,
  ): boolean {
    return (
      previous.size === current.size &&
      [...previous].every(([k, v]) => current.get(k) === v)
    );
  }
}

// -- essay и description --------------------------------------------------------

/** `qtype_essay_question`: оценивается вручную. Вложения не поддерживаются. */
class EssayDefinition extends Definition {
  declare readonly question: EssayData;

  private get format(): number {
    return ["editor", "editorfilepicker"].includes(this.question.responseFormat)
      ? FORMAT_HTML
      : FORMAT_PLAIN;
  }

  normalize(response: unknown): string | null {
    if (response === null || response === undefined) return null;
    if (typeof response === "string") return response;
    throw new TypeError(
      `Ответ на essay — строка, получено ${JSON.stringify(response)}`,
    );
  }

  wordLimitError(response: string): ValidationError | null {
    const { responseRequired, minWordLimit, maxWordLimit } = this.question;
    if (!responseRequired || (!minWordLimit && !maxWordLimit)) return null;
    const count = countWords(response, this.format);
    if (maxWordLimit && count > maxWordLimit)
      return ValidationError.MaxWordLimit;
    if (count < (minWordLimit ?? 0)) return ValidationError.MinWordLimit;
    return null;
  }

  override isGradable(response: string | null): boolean {
    return response !== null && response !== "";
  }

  isComplete(response: string | null): boolean {
    const hasText = response !== null && response !== "";
    if (hasText && this.wordLimitError(response)) return false;
    const meetsInline =
      hasText ||
      !this.question.responseRequired ||
      this.question.responseFormat === "noinline";
    const meetsAttachments = 0 >= this.question.attachmentsRequired;
    return hasText && meetsInline && meetsAttachments;
  }

  override validationError(response: string | null): ValidationError | null {
    if (response === null || this.isComplete(response)) return null;
    return this.wordLimitError(response);
  }

  grade(): Grade {
    return { fraction: null, state: GradeState.NeedsGrading };
  }

  override summarise(response: string | null): string | null {
    return response === null ? null : htmlToText(response, this.format);
  }
}

/** `question_information_item`: оценивать нечего. */
class DescriptionDefinition extends Definition {
  normalize(): null {
    return null;
  }

  isComplete(): boolean {
    return true;
  }

  grade(): Grade {
    return { fraction: null, state: GradeState.Finished };
  }
}

// -- cloze (multianswer) ------------------------------------------------------

type Builder = (
  definition: Definition,
  response: unknown,
  maxMark: number,
) => GradeResult;
let buildResult: Builder;

/** Подключает сборку результата (избегает циклического импорта с api.ts). */
export function setResultBuilder(builder: Builder): void {
  buildResult = builder;
}

/**
 * `qtype_multianswer_question`: подвопросы оцениваются отдельно и
 * складываются с весами `defaultGrade`.
 */
class ClozeDefinition extends Definition {
  readonly subquestions: ClozeSubquestion[];
  readonly parts: Definition[];

  constructor(
    question: ClozeData,
    generalFeedback: TextData,
    options: Required<GradingOptions>,
  ) {
    super(question, generalFeedback);
    this.subquestions = extractCloze(question.questionText.text)[1];
    this.parts = this.subquestions.map((sub) =>
      makeDefinition(sub.question as GradableQuestion, { options }),
    );
  }

  normalize(response: unknown): unknown[] {
    let entries: [number, unknown][] = [];
    if (Array.isArray(response))
      entries = response.map((value, index) => [index, value]);
    else if (response !== null && response !== undefined)
      entries = entriesOf(response, "cloze");
    const given = new Map<number, unknown>();
    for (const [index, value] of entries) {
      checkIndex(
        index,
        (i) => i >= 0 && i < this.parts.length,
        "cloze (подвопрос)",
      );
      given.set(index, value);
    }
    return this.parts.map((part, index) => part.normalize(given.get(index)));
  }

  isComplete(response: unknown[]): boolean {
    return this.parts.every((part, i) => part.isComplete(response[i]));
  }

  override isGradable(response: unknown[]): boolean {
    return this.parts.some((part, i) => part.isGradable(response[i]));
  }

  override validationError(response: unknown[]): ValidationError | null {
    return this.isComplete(response) ? null : ValidationError.AnswerAllParts;
  }

  private static combine(
    overall: GradeState | null,
    next: GradeState,
  ): GradeState {
    const wrongish = (state: GradeState) =>
      state === GradeState.GaveUp || state === GradeState.GradedWrong;
    if (overall === null) return next;
    if (overall === GradeState.GaveUp && next === GradeState.GaveUp)
      return GradeState.GaveUp;
    if (wrongish(overall) && wrongish(next)) return GradeState.GradedWrong;
    if (overall === GradeState.GradedRight && next === GradeState.GradedRight)
      return GradeState.GradedRight;
    return GradeState.GradedPartial;
  }

  weight(index: number): number {
    return this.subquestions[index]!.question.defaultGrade;
  }

  grade(response: unknown[]): Grade {
    let overall: GradeState | null = null;
    let total = 0;
    let maximum = 0;
    const parts: PartResult[] = [];
    this.parts.forEach((part, index) => {
      const weight = this.weight(index);
      maximum += weight;
      const result = buildResult(part, response[index], weight);
      if (!part.isGradable(response[index])) {
        overall = ClozeDefinition.combine(overall, GradeState.GaveUp);
      } else {
        total += (result.fraction ?? 0) * weight;
        overall = ClozeDefinition.combine(overall, result.state);
      }
      parts.push({
        index,
        state: result.state,
        feedback: result.feedback.specific[0] ?? null,
        result,
      });
    });
    if (!maximum)
      return { fraction: null, state: overall ?? GradeState.Finished, parts };
    return {
      fraction: total / maximum,
      state: overall ?? GradeState.GaveUp,
      parts,
    };
  }

  override numPartsRight(response: unknown[]): [number, number] {
    const right = this.parts.filter(
      (part, i) => part.grade(response[i]).state === GradeState.GradedRight,
    ).length;
    return [right, this.parts.length];
  }

  override clearWrong(response: unknown[]): unknown[] {
    return this.parts.map((part, i) =>
      part.grade(response[i]).state === GradeState.GradedRight
        ? response[i]
        : part.normalize(null),
    );
  }

  override correctResponse(): unknown[] | null {
    const correct = this.parts.map((part) => part.correctResponse());
    return correct.some((value) => value !== null) ? correct : null;
  }

  override summarise(response: unknown): string | null {
    const normalized = this.normalize(response);
    return this.parts
      .map((part, i) => `part ${i + 1}: ${part.summarise(normalized[i]) ?? ""}`)
      .join("; ");
  }

  override isSame(previous: unknown[], current: unknown[]): boolean {
    return this.parts.every((part, i) => part.isSame(previous[i], current[i]));
  }

  private weighted(values: number[], fallback: number): number {
    const maximum = this.parts.reduce((sum, _, i) => sum + this.weight(i), 0);
    const total = values.reduce(
      (sum, value, i) => sum + this.weight(i) * value,
      0,
    );
    if (!total) return fallback;
    return total / (this.parts.length ? maximum : 1);
  }

  override minFraction(): number {
    return this.weighted(
      this.parts.map((part) => part.minFraction()),
      0,
    );
  }

  override maxFraction(): number {
    return this.weighted(
      this.parts.map((part) => part.maxFraction()),
      1,
    );
  }
}

// -- выбор определения --------------------------------------------------------

export type Variant = CalculatedVariant | number | Values | null | undefined;

export interface DefinitionOptions {
  variant?: Variant;
  options?: GradingOptions | undefined;
}

function isVariant(value: Variant): value is CalculatedVariant {
  return typeof value === "object" && value !== null && "answerValues" in value;
}

export function resolveOptions(
  options: GradingOptions | undefined,
): Required<GradingOptions> {
  return {
    decsep: options?.decsep ?? ".",
    thousandssep: options?.thousandssep ?? ",",
  };
}

export function makeDefinition(
  question: GradableQuestion,
  { variant, options }: DefinitionOptions = {},
): Definition {
  const settings = resolveOptions(options);
  const general = question.generalFeedback;
  switch (question.qtype) {
    case "calculated":
    case "calculatedsimple":
    case "calculatedmulti": {
      const chosen = isVariant(variant)
        ? variant
        : instantiate(question, variant ?? 1, settings.decsep);
      if (question.qtype === "calculatedmulti") {
        const Cls = question.single
          ? SingleChoiceDefinition
          : MultiChoiceDefinition;
        return new Cls(
          question,
          chosen.generalFeedback,
          chosen.answers,
          question.combinedFeedback,
        );
      }
      return calculatedDefinition(question, chosen, settings);
    }
    case "truefalse":
      return new TrueFalseDefinition(question, general);
    case "multichoice": {
      const Cls = question.single
        ? SingleChoiceDefinition
        : MultiChoiceDefinition;
      return new Cls(
        question,
        general,
        question.answers,
        question.combinedFeedback,
      );
    }
    case "shortanswer":
      return new ShortAnswerDefinition(question, general);
    case "numerical":
      return numericalDefinition(question, general, settings);
    case "match":
      return new MatchDefinition(question, general);
    case "essay":
      return new EssayDefinition(question, general);
    case "description":
      return new DescriptionDefinition(question, general);
    case "multianswer":
      return new ClozeDefinition(question, general, settings);
    default:
      throw new TypeError(
        `Вопрос типа ${JSON.stringify((question as { qtype?: string }).qtype)} не оценивается`,
      );
  }
}
