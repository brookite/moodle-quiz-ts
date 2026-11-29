/**
 * Попытка ответить на вопрос несколько раз — упрощённая модель поведения Moodle.
 *
 * Правила взяты из адаптивного режима (`qbehaviour_adaptive`):
 *
 * - каждая следующая проверка снижает балл на `penalty` за каждую
 *   предыдущую: доля попытки = доля ответа − penalty × (номер − 1);
 * - итог — лучший из полученных результатов, не меньше нуля;
 * - неполный ответ не считается попыткой, повтор того же ответа — тоже;
 * - попытка завершается верным ответом, исчерпанием `maxTries` или вызовом
 *   {@link Attempt.finish}.
 *
 * После неверной проверки предлагается подсказка из `question.hints`
 * (первая после первой проверки и т. д.), как в интерактивном режиме.
 */

import { buildResult, toPublicResponse } from "./api.js";
import { instantiate, type CalculatedVariant } from "./calculated.js";
import {
  makeDefinition,
  resolveOptions,
  type Definition,
  type Variant,
} from "./definitions.js";
import { GradeState } from "./states.js";
import type {
  GradableQuestion,
  GradeResult,
  GradingOptions,
  HintData,
  Response,
} from "./types.js";

/** Одна проверка ответа. */
export interface Try {
  /** Номер попытки с 1; 0 — ответ неполон и попыткой не считается. */
  number: number;
  /** Ответ в виде, который принимает `grade`. */
  response: unknown;
  /** Оценка самого ответа, без штрафа. */
  result: GradeResult;
  /** Доля с учётом штрафа и лучших прошлых попыток. */
  fraction: number;
  mark: number;
  /** Подсказка к следующей попытке (если попытка не завершена). */
  hint: HintData | null;
}

export interface AttemptOptions extends GradingOptions {
  variant?: Variant;
  maxMark?: number;
  /** Штраф за каждую повторную проверку; по умолчанию `question.penalty`. */
  penalty?: number;
  /**
   * Сколько проверок разрешено; не задано — без ограничения. Для поведения
   * интерактивного режима передайте `question.hints.length + 1`.
   */
  maxTries?: number;
}

interface CountedTry extends Try {
  normalized: unknown;
}

export class Attempt {
  readonly variant: CalculatedVariant | null = null;
  readonly maxMark: number;
  readonly penalty: number;
  readonly maxTries: number | null;
  readonly tries: Try[] = [];
  private readonly definition: Definition;
  private readonly counted: CountedTry[] = [];
  private final: GradeResult | null = null;

  constructor(
    readonly question: GradableQuestion,
    options: AttemptOptions = {},
  ) {
    const settings = resolveOptions(options);
    if (
      question.qtype === "calculated" ||
      question.qtype === "calculatedsimple" ||
      question.qtype === "calculatedmulti"
    ) {
      const variant = options.variant;
      this.variant =
        typeof variant === "object" &&
        variant !== null &&
        "answerValues" in variant
          ? (variant as CalculatedVariant)
          : instantiate(
              question,
              (variant as number | undefined) ?? 1,
              settings.decsep,
            );
    }
    this.definition = makeDefinition(question, {
      variant: this.variant,
      options: settings,
    });
    this.maxMark = options.maxMark ?? question.defaultGrade;
    this.penalty = options.penalty ?? question.penalty;
    this.maxTries = options.maxTries ?? null;
  }

  // -- состояние ---------------------------------------------------------------

  get hints(): readonly HintData[] {
    return this.variant ? this.variant.hints : this.question.hints;
  }

  get finished(): boolean {
    return this.final !== null;
  }

  get fraction(): number | null {
    const last = this.counted.at(-1);
    if (last) return last.fraction;
    return this.final ? this.final.fraction : null;
  }

  get mark(): number | null {
    const fraction = this.fraction;
    return fraction === null ? null : fraction * this.maxMark;
  }

  get state(): GradeState {
    if (this.final) return this.final.state;
    if (this.counted.at(-1)?.result.state === GradeState.GradedRight)
      return GradeState.Complete;
    return GradeState.Todo;
  }

  get triesLeft(): number | null {
    return this.maxTries === null
      ? null
      : Math.max(0, this.maxTries - this.counted.length);
  }

  /** Итог завершённой попытки. */
  get result(): GradeResult | null {
    return this.final;
  }

  // -- действия ------------------------------------------------------------------

  /** Проверить ответ («Проверить» в Moodle). */
  submit(response: Response): Try {
    if (this.finished) throw new Error("Попытка уже завершена");
    const normalized = this.definition.normalize(response);
    const raw = buildResult(this.definition, normalized, this.maxMark);

    if (!raw.complete) {
      const best = this.fraction ?? 0;
      return {
        number: 0,
        response: toPublicResponse(normalized),
        result: { ...raw, state: GradeState.Invalid },
        fraction: best,
        mark: best * this.maxMark,
        hint: null,
      };
    }
    const last = this.counted.at(-1);
    if (last && this.definition.isSame(last.normalized, normalized))
      return publicTry(last);

    const attempt = this.count(normalized, raw);
    if (raw.state === GradeState.GradedRight || this.triesLeft === 0)
      this.finishWith(attempt);
    return publicTry(attempt);
  }

  /** Завершить попытку; `response` — последний несохранённый ответ. */
  finish(response?: Response): GradeResult {
    if (this.final) return this.final;
    if (response !== undefined && response !== null) {
      const normalized = this.definition.normalize(response);
      const last = this.counted.at(-1);
      if (!last || !this.definition.isSame(last.normalized, normalized)) {
        const raw = buildResult(this.definition, normalized, this.maxMark);
        if (raw.state !== GradeState.GaveUp) this.count(normalized, raw);
      }
    }
    const last = this.counted.at(-1);
    if (!last) {
      this.final = buildResult(
        this.definition,
        this.definition.normalize(null),
        this.maxMark,
      );
      return this.final;
    }
    return this.finishWith(last);
  }

  /**
   * Ответ для следующей проверки: последний, а если подсказка велит
   * (`clearWrong`) — без неверных частей.
   */
  retryResponse(): unknown {
    const last = this.counted.at(-1);
    if (!last) return toPublicResponse(this.definition.normalize(null));
    if (last.hint?.clearWrong)
      return toPublicResponse(this.definition.clearWrong(last.normalized));
    return toPublicResponse(last.normalized);
  }

  // -- внутреннее ----------------------------------------------------------------

  private count(normalized: unknown, raw: GradeResult): CountedTry {
    const number = this.counted.length + 1;
    const best = this.counted.at(-1)?.fraction ?? 0;
    const adjusted = Math.max(
      best,
      (raw.fraction ?? 0) - this.penalty * (number - 1),
    );

    const finishing =
      raw.state === GradeState.GradedRight ||
      (this.maxTries !== null && number >= this.maxTries);
    const hint =
      !finishing && number <= this.hints.length
        ? this.hints[number - 1]!
        : null;

    let feedback = raw.feedback;
    if (hint) {
      let numPartsRight = feedback.numPartsRight;
      if (hint.showNumberCorrect && raw.state === GradeState.GradedPartial)
        numPartsRight = this.definition.numPartsRight(normalized);
      feedback = { ...feedback, hint, numPartsRight };
    }

    const attempt: CountedTry = {
      number,
      normalized,
      response: toPublicResponse(normalized),
      result: { ...raw, feedback },
      fraction: adjusted,
      mark: adjusted * this.maxMark,
      hint,
    };
    this.counted.push(attempt);
    this.tries.push(publicTry(attempt));
    return attempt;
  }

  private finishWith(attempt: CountedTry): GradeResult {
    this.final = {
      ...attempt.result,
      fraction: attempt.fraction,
      mark: attempt.mark,
      feedback: { ...attempt.result.feedback, hint: null },
    };
    return this.final;
  }
}

function publicTry({ normalized: _, ...rest }: CountedTry): Try {
  return rest;
}
