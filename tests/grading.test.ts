/**
 * Тесты оценивания на общих фикстурах (tests/fixtures/grading-*.{xml,json}).
 *
 * Те же фикстуры прогоняет moodle-quiz-python, поэтому обе библиотеки обязаны
 * давать одинаковые результаты.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AnswerProcessor,
  Attempt,
  Category,
  FormulaError,
  GradeState,
  Hint,
  MultiChoice,
  Numerical,
  Text,
  calculate,
  checkAnswerKey,
  clearWrong,
  compareStringWithWildcard,
  correctResponse,
  extractCloze,
  findFormulaErrors,
  findFormulaErrorsInText,
  floatToText,
  formatFloat,
  grade,
  maxFraction,
  minFraction,
  numPartsRight,
  parseXml,
  replaceExpressionsInText,
  roundHalfUp,
  summariseResponse,
  validateCloze,
  type GradableQuestion,
  type GradeResult,
} from "../src/index.js";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CASES: any = JSON.parse(fixture("grading-cases.json"));
const QUIZ = parseXml(fixture("grading-questions.xml"));
const QUESTIONS = new Map(
  QUIZ.realQuestions().map((q) => [q.name, q as unknown as GradableQuestion]),
);

function question(name: string): GradableQuestion {
  const found = QUESTIONS.get(name);
  if (!found) throw new Error(`Нет вопроса ${name}`);
  return found;
}

function close(
  actual: number | null | undefined,
  expected: number | null,
): void {
  if (expected === null) expect(actual ?? null).toBeNull();
  else expect(actual).toBeCloseTo(expected, 7);
}

const label = (c: { question: string; response?: unknown }) =>
  `${c.question}: ${JSON.stringify(c.response)}`;

type Check = (result: GradeResult) => unknown;
const checks: Record<string, Check> = {
  state: (r) => r.state,
  complete: (r) => r.complete,
  validation_error: (r) => r.validationError,
  specific: (r) => r.feedback.specific.map((t) => t.text),
  combined: (r) => r.feedback.combined?.text ?? null,
  num_parts_right: (r) => r.feedback.numPartsRight,
  right_answer: (r) => r.feedback.rightAnswer,
  general: (r) => r.feedback.general.text,
  matched: (r) => r.matched?.text.text ?? null,
  parts: (r) => r.parts.map((p) => [p.index, p.state]),
  part_feedback: (r) => r.parts.map((p) => p.feedback?.text ?? null),
};

describe("grade", () => {
  for (const c of CASES.grade) {
    it(label(c), () => {
      const result = grade(question(c.question), c.response, {
        variant: c.variant,
        ...(c.max_mark !== undefined ? { maxMark: c.max_mark } : {}),
        ...c.options,
      });
      for (const [key, value] of Object.entries(c.expect)) {
        if (key.startsWith("_")) continue;
        if (key === "fraction" || key === "mark")
          close(result[key], value as number | null);
        else if (key === "max_mark") close(result.maxMark, value as number);
        else expect(checks[key]!(result), key).toEqual(value);
      }
    });
  }
});

describe("correctResponse", () => {
  for (const c of CASES.correct_response) {
    it(c.question, () => {
      expect(
        correctResponse(question(c.question), { variant: c.variant }),
      ).toEqual(c.expect);
    });
  }
});

describe("summariseResponse", () => {
  for (const c of CASES.summarise) {
    it(label(c), () => {
      expect(summariseResponse(question(c.question), c.response)).toBe(
        c.expect,
      );
    });
  }
});

describe("numPartsRight", () => {
  for (const c of CASES.num_parts_right) {
    it(label(c), () => {
      expect(numPartsRight(question(c.question), c.response)).toEqual(c.expect);
    });
  }
});

describe("clearWrong", () => {
  for (const c of CASES.clear_wrong) {
    it(label(c), () => {
      expect(clearWrong(question(c.question), c.response)).toEqual(c.expect);
    });
  }
});

describe("fraction range", () => {
  for (const c of CASES.fractions) {
    it(c.question, () => {
      close(minFraction(question(c.question)), c.min);
      close(maxFraction(question(c.question)), c.max);
    });
  }
});

describe("Attempt", () => {
  for (const c of CASES.attempt) {
    it(c.question, () => {
      const attempt = new Attempt(question(c.question), {
        penalty: c.penalty,
        ...(c.max_tries !== undefined ? { maxTries: c.max_tries } : {}),
      });
      c.submit.forEach((response: unknown, i: number) => {
        const [number, fraction, state] = c.expect_tries[i];
        const tried = attempt.submit(response as never);
        expect([tried.number, tried.result.state]).toEqual([number, state]);
        close(tried.fraction, fraction);
      });
      expect(attempt.finished).toBe(c.expect.finished);
      close(attempt.fraction, c.expect.fraction);
      if (c.expect.state) expect(attempt.state).toBe(c.expect.state);
    });
  }

  it("offers hints, clears wrong parts and finishes", () => {
    const source = question("mc_multi") as unknown as MultiChoice;
    const withHint = new MultiChoice({
      ...source,
      hints: [
        new Hint({
          text: Text.html("Think odd."),
          showNumberCorrect: true,
          clearWrong: true,
        }),
      ],
    });
    const attempt = new Attempt(withHint, { maxTries: 2 });
    const first = attempt.submit([0, 1]);
    expect(first.hint?.text.text).toBe("Think odd.");
    expect(first.result.feedback.numPartsRight).toBeNull();
    expect(attempt.retryResponse()).toEqual([0]);
    expect(attempt.triesLeft).toBe(1);
    const result = attempt.finish([0, 2]);
    expect(result.state).toBe(GradeState.GradedRight);
    close(result.fraction, 1 - withHint.penalty);
    expect(attempt.finish()).toBe(result);
    expect(() => attempt.submit([0])).toThrow();
  });

  it("gives up without tries", () => {
    const attempt = new Attempt(question("sa_frogtoad"));
    expect(attempt.finish().state).toBe(GradeState.GaveUp);
    expect(attempt.fraction).toBeNull();
  });
});

describe("checkAnswerKey", () => {
  for (const c of CASES.answer_key) {
    it(c.question, () => {
      expect(checkAnswerKey(question(c.question)).map((p) => p.code)).toEqual(
        c.expect,
      );
    });
  }
});

describe("building blocks", () => {
  it.each(CASES.wildcard as [string, string, boolean, boolean][])(
    "compareStringWithWildcard(%j, %j, %j) = %j",
    (string, pattern, ignoreCase, expected) => {
      expect(compareStringWithWildcard(string, pattern, ignoreCase)).toBe(
        expected,
      );
    },
  );

  for (const c of CASES.apply_units) {
    it(`applyUnits(${JSON.stringify(c.input)})`, () => {
      const processor = new AnswerProcessor(
        c.units.map(([name, multiplier]: [string, number]) => ({
          name,
          multiplier,
        })),
        c.unitsbefore ?? false,
        c.decsep ?? ".",
        c.thousandssep ?? ",",
      );
      const [value, unit, multiplier] = processor.applyUnits(
        c.input,
        c.separate_unit ?? null,
      );
      const [expectedValue, expectedUnit, expectedMultiplier] = c.expect;
      close(value, expectedValue);
      expect(unit).toBe(expectedUnit);
      if (expectedMultiplier === null) expect(multiplier).toBeNull();
      else
        expect(Math.abs(multiplier! - expectedMultiplier)).toBeLessThan(1e-4);
    });
  }

  it.each(
    CASES.format_float as [
      number | string,
      number | null,
      number | null,
      string,
      string,
    ][],
  )(
    "formatFloat(%j, %j, %j, %j) = %j",
    (x, length, format, decsep, expected) => {
      expect(formatFloat(x, length, format, decsep)).toBe(expected);
    },
  );

  it.each(CASES.float_to_text as [number, string][])(
    "floatToText(%j) = %j",
    (x, expected) => {
      expect(floatToText(x)).toBe(expected);
    },
  );

  it.each(CASES.round_half_up as [number, number, number][])(
    "roundHalfUp(%j, %j) = %j",
    (x, places, expected) => {
      expect(roundHalfUp(x, places)).toBe(expected);
    },
  );

  it.each(CASES.formula_errors.ok as string[])("formula ok: %j", (formula) => {
    expect(findFormulaErrors(formula)).toBeNull();
  });

  it.each(CASES.formula_errors.error as string[])(
    "formula error: %j",
    (formula) => {
      expect(findFormulaErrors(formula)).toBeTruthy();
    },
  );

  it.each(CASES.formula_errors_in_text.ok as string[])(
    "formulas in text ok: %j",
    (text) => {
      expect(findFormulaErrorsInText(text)).toBeNull();
    },
  );

  it.each(CASES.formula_errors_in_text.error as string[])(
    "formulas in text error: %j",
    (text) => {
      expect(findFormulaErrorsInText(text)).toBeTruthy();
    },
  );

  for (const c of CASES.calculate) {
    it(`calculate(${c.expression})`, () => {
      if (c.error)
        expect(() => calculate(c.expression, c.values)).toThrow(FormulaError);
      else close(calculate(c.expression, c.values), c.expect);
    });
  }

  for (const c of CASES.replace_expressions) {
    it(`replaceExpressionsInText(${JSON.stringify(c.text)})`, () => {
      expect(
        replaceExpressionsInText(c.text, c.values, null, null, c.decsep),
      ).toBe(c.expect);
    });
  }
});

describe("cloze", () => {
  it("extracts the structure", () => {
    const [text, subs] = extractCloze(
      (question("cloze_mixed") as unknown as { questionText: Text })
        .questionText.text,
    );
    expect(text).toBe("Pi is {#1}; pick the odd numbers: {#2}; capital: {#3}.");
    const [numerical, multiresponse, shortanswer] = subs.map(
      (sub) => sub.question,
    );
    expect(numerical).toBeInstanceOf(Numerical);
    expect(numerical!.defaultGrade).toBe(2);
    expect(
      (numerical as Numerical).answers.map((a) => [
        a.text.text,
        a.fraction,
        a.tolerance,
      ]),
    ).toEqual([
      ["3.14", 1, 0.01],
      ["3.1", 0.5, 0.1],
    ]);
    expect(multiresponse).toBeInstanceOf(MultiChoice);
    expect((multiresponse as MultiChoice).single).toBe(false);
    expect(multiresponse!.answers.map((a) => a.fraction)).toEqual([
      0.5, -0.5, 0.5,
    ]);
    expect((shortanswer as { useCase: boolean }).useCase).toBe(true);
    expect(subs[2]!.layout).toBeNull();
    expect(validateCloze(subs)).toEqual([]);
  });

  it("decodes escapes and entities", () => {
    const [, subs] = extractCloze(
      "{1:SA:=a\\}b#c\\#d~%50%x&amp;y~caf&eacute;~q&apos;r}",
    );
    expect(
      subs[0]!.question.answers.map((a) => [
        a.text.text,
        a.fraction,
        a.feedback.text,
      ]),
    ).toEqual([
      ["a}b", 1, "c#d"],
      ["x&y", 0.5, ""],
      ["café", 0, ""],
      ["q&apos;r", 0, ""],
    ]);
  });

  it("reports malformed subquestions", () => {
    const [, subs] = extractCloze("{1:MC:only}{1:NM:=abc}");
    const errors = validateCloze(subs);
    expect(errors.some((e) => e.includes("двух"))).toBe(true);
    expect(errors.some((e) => e.includes("числом"))).toBe(true);
    expect(validateCloze([])).toEqual(["В тексте нет ни одного подвопроса"]);
  });
});

describe("response shapes", () => {
  it("rejects the wrong shapes", () => {
    expect(() => grade(question("tf_true"), "true")).toThrow(TypeError);
    expect(() => grade(question("mc_single"), 7)).toThrow(RangeError);
    expect(() => grade(question("mc_multi"), 1)).toThrow(TypeError);
    expect(() => grade(question("match_foursubq"), { 4: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      grade(
        new Category({ category: "$course$/x" }) as unknown as GradableQuestion,
        null,
      ),
    ).toThrow(TypeError);
  });

  it("grades plain JSON copies of questions", () => {
    const copy = JSON.parse(JSON.stringify(question("cloze_twosubq")));
    expect(grade(copy, ["Owl", 2]).state).toBe(GradeState.GradedRight);
    const calc = JSON.parse(JSON.stringify(question("calc_sum")));
    expect(grade(calc, "6", { variant: 1 }).fraction).toBe(1);
  });
});
