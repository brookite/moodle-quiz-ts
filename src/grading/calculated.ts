/**
 * Вариант calculated-вопроса: значения переменных и всё, что из них вычисляется.
 *
 * В Moodle вариант выбирается в начале попытки (`qtype_calculated_question_helper`):
 * значения переменных берутся из одного элемента набора данных, затем
 * вычисляются ответы и подставляются `{x}` и `{=…}` в тексты.
 */

import {
  calculate,
  formatFloat,
  replaceExpressionsInText,
  type Values,
} from "./formulas.js";
import type {
  CalculatedAnswerData,
  CalculatedData,
  HintData,
  TextData,
} from "./types.js";

const TextFormatPlain = 2;

export interface CalculatedVariant {
  /** Номер элемента набора данных (с 1); 0 — значения заданы явно. */
  number: number;
  /** Значения переменных в том виде, как они записаны в наборе данных. */
  values: Record<string, string>;
  questionText: TextData;
  generalFeedback: TextData;
  /**
   * Ответы варианта. У calculated `text` — вычисленное значение,
   * отформатированное по `correctAnswerLength`/`correctAnswerFormat`;
   * у calculatedmulti — текст варианта с подставленными значениями.
   */
  answers: CalculatedAnswerData[];
  /** Точные значения ответов calculated (`null` для `*` и calculatedmulti). */
  answerValues: (number | null)[];
  hints: HintData[];
}

/** Сколько вариантов даёт набор данных (наименьшее число элементов). */
export function numVariants(question: CalculatedData): number {
  if (!question.datasetDefinitions.length) return 1;
  return Math.min(...question.datasetDefinitions.map((d) => d.items.length));
}

/** Значения переменных из элемента набора данных номер `number` (с 1). */
export function datasetValues(
  question: CalculatedData,
  number: number,
): Record<string, string> {
  const available = numVariants(question);
  if (!(number >= 1 && number <= available))
    throw new RangeError(`Вариант ${number} вне диапазона 1..${available}`);
  const values: Record<string, string> = {};
  for (const definition of question.datasetDefinitions) {
    const item =
      definition.items.find((i) => i.number === number) ??
      definition.items[number - 1]!;
    values[definition.name] = item.value;
  }
  return values;
}

function replaceIn<T extends TextData>(
  text: T,
  values: Values,
  length: number | null = null,
  format: number | null = null,
  decsep = ".",
): T {
  return {
    ...text,
    text: replaceExpressionsInText(text.text, values, length, format, decsep),
  };
}

/**
 * Вариант вопроса: `variant` — номер элемента набора данных или явные значения.
 *
 * @throws FormulaError формула недопустима или не вычисляется при этих значениях.
 */
export function instantiate(
  question: CalculatedData,
  variant: number | Values = 1,
  decsep = ".",
): CalculatedVariant {
  let number: number;
  let values: Record<string, string>;
  if (typeof variant === "number") {
    number = variant;
    values = datasetValues(question, variant);
  } else {
    number = 0;
    values = Object.fromEntries(
      Object.entries(variant).map(([name, value]) => [
        name,
        typeof value === "string" ? value : formatFloat(value),
      ]),
    );
  }

  const multi = question.qtype === "calculatedmulti";
  const answers: CalculatedAnswerData[] = [];
  const answerValues: (number | null)[] = [];
  for (const answer of question.answers) {
    const length = answer.correctAnswerLength;
    const format = answer.correctAnswerFormat;
    const formula = answer.text.text;
    const feedback = replaceIn(answer.feedback, values, length, format, decsep);
    let text: TextData;
    let value: number | null = null;
    if (multi) {
      text =
        formula && formula !== "*"
          ? replaceIn(answer.text, values, length, format, decsep)
          : answer.text;
    } else if (formula && formula !== "*") {
      value = calculate(formula, values);
      text = {
        text: formatFloat(value, length, format, decsep),
        format: TextFormatPlain,
      };
    } else {
      text = answer.text;
    }
    answers.push({ ...answer, text, feedback });
    answerValues.push(value);
  }

  return {
    number,
    values,
    questionText: replaceIn(question.questionText, values, null, null, decsep),
    generalFeedback: replaceIn(
      question.generalFeedback,
      values,
      null,
      null,
      decsep,
    ),
    answers,
    answerValues,
    hints: question.hints.map((hint) => ({
      ...hint,
      text: replaceIn(hint.text, values, null, null, decsep),
    })),
  };
}
