/**
 * Разбор текста cloze-вопроса (`{1:SHORTANSWER:=Париж~%50%Paris}`) на подвопросы.
 *
 * Повторяет `qtype_multianswer_extract_question` и
 * `qtype_multianswer_validate_question` из Moodle.
 */

import { ShowUnits, TextFormat } from "./enums.js";
import { numberPrefix } from "./grading/primitives.js";
import { decodeEntities } from "./grading/text.js";
import { isValidNumber } from "./grading/numbers.js";
import {
  Answer,
  MultiChoice,
  Numerical,
  NumericalAnswer,
  ShortAnswer,
  Text,
} from "./model.js";

/** Как показан multichoice-подвопрос (`qtype_multichoice_base::LAYOUT_*`). */
export enum ClozeLayout {
  Dropdown = 0,
  Vertical = 1,
  Horizontal = 2,
}

/** Подвопрос cloze. Его вес — `question.defaultGrade`. */
export interface ClozeSubquestion {
  /** Номер места в тексте: подвопрос стоит на месте `{#position}`. */
  position: number;
  question: ShortAnswer | Numerical | MultiChoice;
  /** Раскладка multichoice-подвопроса; `null` для остальных типов. */
  layout: ClozeLayout | null;
  /** Исходная запись, например `{1:SA:=Париж}`. */
  source: string;
}

// -- регулярные выражения multianswer ------------------------------------------

// `\n?$` — конец строки или перевод строки перед ним, как `$` в Moodle.
const fraction = "=|%(-?[0-9]+(?:[.,][0-9]*)?)%";
const answer = ".+?(?<!\\\\)(?<!&)(?<!&amp;)(?=[~#}]|\\n?$)";
const feedback = ".*?(?<!\\\\)(?=[~}]|\\n?$)";
const alternative = `(${fraction})?(${answer})(#(${feedback}))?`;

const numberRe = "-?(([0-9]+[.,]?[0-9]*|[.,][0-9]+)([eE][-+]?[0-9]+)?)";
const numericalAlternative = new RegExp(
  `^(${numberRe})(:${numberRe})?(?=\\n?$)`,
  "s",
);

const types =
  "(NUMERICAL|NM)|(MULTICHOICE|MC)|(MULTICHOICE_V|MCV)|(MULTICHOICE_H|MCH)|" +
  "(SHORTANSWER|SA|MW)|(SHORTANSWER_C|SAC|MWC)|" +
  "(MULTICHOICE_S|MCS)|(MULTICHOICE_VS|MCVS)|(MULTICHOICE_HS|MCHS)|" +
  "(MULTIRESPONSE|MR)|(MULTIRESPONSE_H|MRH)|(MULTIRESPONSE_S|MRS)|(MULTIRESPONSE_HS|MRHS)";
const subquestionRe = new RegExp(
  `\\{([0-9]*):(${types}):(${alternative}(~${alternative})*)\\}`,
  "s",
);
const nextAlternative = new RegExp(`~?${alternative}`, "s");

// Номера групп в subquestionRe.
const NORM = 1;
const ALTERNATIVES = 16;
type Kind = [
  qtype: "numerical" | "multichoice" | "shortanswer",
  single: boolean,
  shuffle: boolean,
  layout: ClozeLayout | null,
  useCase: boolean,
];
// Группа типа → вид подвопроса.
const kinds = new Map<number, Kind>([
  [3, ["numerical", true, false, null, false]],
  [4, ["multichoice", true, false, ClozeLayout.Dropdown, false]],
  [5, ["multichoice", true, false, ClozeLayout.Vertical, false]],
  [6, ["multichoice", true, false, ClozeLayout.Horizontal, false]],
  [7, ["shortanswer", true, false, null, false]],
  [8, ["shortanswer", true, false, null, true]],
  [9, ["multichoice", true, true, ClozeLayout.Dropdown, false]],
  [10, ["multichoice", true, true, ClozeLayout.Vertical, false]],
  [11, ["multichoice", true, true, ClozeLayout.Horizontal, false]],
  [12, ["multichoice", false, false, ClozeLayout.Vertical, false]],
  [13, ["multichoice", false, false, ClozeLayout.Horizontal, false]],
  [14, ["multichoice", false, true, ClozeLayout.Vertical, false]],
  [15, ["multichoice", false, true, ClozeLayout.Horizontal, false]],
]);

/** Раскрывает HTML-сущности (их вставляет редактор) и экранирование `\}`, `\#`. */
function unescape(text: string): string {
  return decodeEntities(text).replaceAll("\\}", "}").replaceAll("\\#", "#");
}

interface Alternative {
  answer: string;
  fraction: number;
  feedback: string | null;
  tolerance: number | null;
}

function parseSubquestion(
  match: RegExpExecArray,
  position: number,
): ClozeSubquestion {
  const norm = match[NORM];
  const weight = norm ? Number(norm) : 1;
  const group = [...kinds.keys()].find((index) => match[index]);
  const [qtype, single, shuffle, layout, useCase] = kinds.get(group!)!;

  let answers: Alternative[] = [];
  let hasSpecificFraction = false;
  let remaining = match[ALTERNATIVES] ?? "";
  for (
    let alt = nextAlternative.exec(remaining);
    alt;
    alt = nextAlternative.exec(remaining)
  ) {
    const [whole, mark, percent, rawAnswer = "", , rawFeedback] = alt;
    let value: number;
    if (mark === "=") value = 1;
    else if (percent && percent !== "0") {
      // %0% не считается явной оценкой.
      value = 0.01 * Number(percent.replace(",", "."));
      hasSpecificFraction = true;
    } else value = 0;

    let text = rawAnswer;
    let tolerance: number | null = null;
    const numeric =
      qtype === "numerical" ? numericalAlternative.exec(rawAnswer) : null;
    if (numeric) {
      text = numeric[1]!;
      tolerance = numeric[5] !== undefined ? numberPrefix(numeric[6]!) : 0;
    } else {
      text = unescape(rawAnswer);
    }
    answers.push({
      answer: text,
      fraction: value,
      feedback: rawFeedback !== undefined ? unescape(rawFeedback) : null,
      tolerance,
    });
    remaining = remaining.slice(remaining.indexOf(whole) + whole.length);
  }

  // В multiresponse положительные оценки в сумме дают 1, а не максимум 1.
  if (qtype === "multichoice" && !single) {
    const total = answers.reduce(
      (sum, alt) => sum + (alt.fraction > 0 ? alt.fraction : 0),
      0,
    );
    if (total) {
      answers = answers.map((alt) => {
        if (alt.fraction > 0) return { ...alt, fraction: alt.fraction / total };
        // Без явных оценок каждый неверный вариант отменяет один верный.
        if (!hasSpecificFraction) return { ...alt, fraction: -(1 / total) };
        return alt;
      });
    }
  }

  const source = match[0];
  const questionText = new Text(source, TextFormat.Html);
  let question: ShortAnswer | Numerical | MultiChoice;
  if (qtype === "numerical") {
    question = new Numerical({
      questionText,
      defaultGrade: weight,
      answers: answers.map(
        (alt) =>
          new NumericalAnswer({
            text: new Text(alt.answer, TextFormat.Plain),
            fraction: alt.fraction,
            feedback: Text.html(alt.feedback ?? ""),
            tolerance: alt.tolerance ?? 0,
          }),
      ),
      showUnits: ShowUnits.None,
      unitGradingType: 0,
      unitPenalty: 1,
    });
  } else if (qtype === "shortanswer") {
    question = new ShortAnswer({
      questionText,
      defaultGrade: weight,
      useCase,
      answers: answers.map(
        (alt) =>
          new Answer({
            text: new Text(alt.answer, TextFormat.Plain),
            fraction: alt.fraction,
            feedback: Text.html(alt.feedback ?? ""),
          }),
      ),
    });
  } else {
    question = new MultiChoice({
      questionText,
      defaultGrade: weight,
      single,
      shuffleAnswers: shuffle,
      answerNumbering: "none",
      answers: answers.map(
        (alt) =>
          new Answer({
            text: Text.html(alt.answer),
            fraction: alt.fraction,
            feedback: Text.html(alt.feedback ?? ""),
          }),
      ),
    });
  }
  return { position, question, layout, source };
}

/** Текст cloze → `[текст с {#1}, {#2}… на местах подвопросов, подвопросы]`. */
export function extractCloze(text: string): [string, ClozeSubquestion[]] {
  const subquestions: ClozeSubquestion[] = [];
  let position = 1;
  for (
    let match = subquestionRe.exec(text);
    match;
    match = subquestionRe.exec(text)
  ) {
    subquestions.push(parseSubquestion(match, position));
    text = text.replace(match[0], () => `{#${position}}`);
    position += 1;
  }
  return [text, subquestions];
}

/** Ошибки, из-за которых Moodle не импортирует вопрос (пустой список — всё в порядке). */
export function validateCloze(subquestions: ClozeSubquestion[]): string[] {
  if (!subquestions.length) return ["В тексте нет ни одного подвопроса"];
  const errors: string[] = [];
  subquestions.forEach((sub, index) => {
    const number = index + 1;
    const question = sub.question;
    const answered = question.answers.filter((a) => a.text.text.trim() !== "");
    let hasFull = false;
    for (const answer of answered) {
      const value = answer.text.text.trim();
      if (
        question instanceof Numerical &&
        !(isValidNumber(value) || value === "*")
      )
        errors.push(
          `Подвопрос ${number}: ответ «${value}» должен быть числом или *`,
        );
      if (answer.fraction === 1) hasFull = true;
      if (
        question instanceof MultiChoice &&
        !question.single &&
        answer.fraction > 0
      )
        hasFull = true;
    }
    if (question instanceof MultiChoice && answered.length < 2)
      errors.push(`Подвопрос ${number}: нужно не меньше двух вариантов`);
    else if (!answered.length)
      errors.push(`Подвопрос ${number}: нет ни одного ответа`);
    if (!hasFull)
      errors.push(`Подвопрос ${number}: ни один ответ не даёт 100%`);
  });
  return errors;
}
