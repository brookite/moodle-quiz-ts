/** Разбор числового ответа с единицами и проверка допуска. */

import { trim } from "./primitives.js";
import type { UnitData } from "./types.js";

/** Константы допуска (`ToleranceType` модели). */
const Relative = 1;
const Nominal = 2;
const Geometric = 3;

/**
 * Добавка к допуску, чтобы «равные на вид» числа не расходились из-за
 * двоичного представления (MDL-3225).
 */
export const TOLERANCE_EPSILON = 1e-14;

const exponentForms = /(?:e|E|(?:x|\*|×)10(?:\^|\*\*))([+-]?[0-9]+)/g;
const numberPart = "[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:e[-+]?[0-9]+)?";
const numberFirst = new RegExp(`^${numberPart}`);
const numberLast = new RegExp(`${numberPart}$`);

/** Результат {@link AnswerProcessor.applyUnits}. */
export type AppliedUnits = [
  value: number | null,
  unit: string | null,
  multiplier: number | null,
];

/**
 * `qtype_numerical_answer_processor`: число и единица из ответа студента.
 */
export class AnswerProcessor {
  readonly units = new Map<string, number>();

  /**
   * @param units единицы вопроса; первая — единица по умолчанию.
   * @param unitsBefore единица пишется перед числом (`$100`).
   */
  constructor(
    units: Iterable<UnitData> = [],
    readonly unitsBefore = false,
    readonly decsep = ".",
    readonly thousandssep = ",",
  ) {
    for (const unit of units)
      if (!this.units.has(unit.name))
        this.units.set(unit.name, unit.multiplier);
  }

  containsThousandsSeparator(value: string): boolean {
    if (this.thousandssep !== "." && this.thousandssep !== ",") return false;
    return value.includes(this.thousandssep);
  }

  /**
   * Ответ → `[значение, единица, множитель]`.
   *
   * Значение `null` — в ответе нет числа. Множитель `null` — единица не из
   * списка вопроса; иначе значение × множитель приводит ответ к единице по
   * умолчанию.
   */
  applyUnits(
    response: string | null | undefined,
    separateUnit: string | null = null,
  ): AppliedUnits {
    if (response == null || trim(response) === "") return [null, null, null];

    // Пробелы могут быть разделителями тысяч; 3x10^8 и т. п. → 3e8.
    response = response.replaceAll(" ", "").replace(exponentForms, "e$1");

    // Если есть точка или несколько запятых, запятые — разделители тысяч,
    // иначе запятая — десятичный разделитель.
    if (response.includes(".") || response.split(",").length - 1 > 1) {
      response = response.replaceAll(",", "");
    } else {
      for (const [search, replacement] of [
        [this.thousandssep, ""],
        [this.decsep, "."],
        [",", "."],
      ] as const) {
        if (search) response = response.replaceAll(search, replacement);
      }
    }

    const match = (this.unitsBefore ? numberLast : numberFirst).exec(response);
    if (!match) return [null, null, null];

    const numberString = match[0];
    let unit = this.unitsBefore
      ? response.slice(0, response.length - numberString.length)
      : response.slice(numberString.length);
    if (separateUnit !== null) unit = separateUnit;

    const multiplierBase = this.units.get(unit);
    const multiplier =
      multiplierBase !== undefined && multiplierBase !== 0
        ? 1 / multiplierBase
        : null;
    return [Number(numberString), unit, multiplier];
  }

  defaultUnit(): string | undefined {
    return this.units.keys().next().value;
  }

  addUnit(
    answer: string,
    unit: string | undefined = this.defaultUnit(),
  ): string {
    if (!unit) return answer;
    return this.unitsBefore ? `${unit} ${answer}` : `${answer} ${unit}`;
  }

  isKnownUnit(unit: string): boolean {
    return this.units.has(unit);
  }
}

/** Интервал засчитываемых значений (`qtype_numerical_answer::get_tolerance_interval`). */
export function toleranceInterval(
  answer: number,
  tolerance: number,
  toleranceType: number = Nominal,
): [number, number] {
  tolerance = Math.abs(tolerance);
  const widened = tolerance + TOLERANCE_EPSILON;
  switch (toleranceType) {
    case Relative: {
      const spread = Math.abs(answer) * widened;
      return [answer - spread, answer + spread];
    }
    case Nominal: {
      const spread =
        tolerance +
        TOLERANCE_EPSILON *
          Math.max(tolerance, Math.abs(answer), TOLERANCE_EPSILON);
      return [answer - spread, answer + spread];
    }
    case Geometric: {
      const quotient = 1 + Math.abs(widened);
      return answer < 0
        ? [answer * quotient, answer / quotient]
        : [answer / quotient, answer * quotient];
    }
    default:
      throw new RangeError(`Неизвестный тип допуска: ${toleranceType}`);
  }
}

export function withinTolerance(
  answer: number,
  tolerance: number,
  value: number,
  toleranceType: number = Nominal,
): boolean {
  const [low, high] = toleranceInterval(answer, tolerance, toleranceType);
  return low <= value && value <= high;
}

/** Строка — число без единицы (`qtype_numerical::is_valid_number`). */
export function isValidNumber(text: string): boolean {
  const [value, unit] = new AnswerProcessor().applyUnits(text);
  return value !== null && !unit;
}
