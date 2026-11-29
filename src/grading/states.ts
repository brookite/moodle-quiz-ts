/** Состояния ответа на вопрос — те же, что у `question_state` в Moodle. */

export const GradeState = {
  GradedRight: "gradedright",
  GradedPartial: "gradedpartial",
  GradedWrong: "gradedwrong",
  /** Ответа, который можно оценить, нет. */
  GaveUp: "gaveup",
  /** Нужна ручная проверка (эссе). */
  NeedsGrading: "needsgrading",
  /** Вопрос без оценки (описание). */
  Finished: "finished",
  // Промежуточные состояния попытки (Attempt).
  Todo: "todo",
  Complete: "complete",
  Invalid: "invalid",
} as const;

export type GradeState = (typeof GradeState)[keyof typeof GradeState];

/** Доли ближе этого к 0 или 1 считаются ровно 0 или 1. */
export const FRACTION_EPSILON = 0.000001;

/** `question_state::graded_state_for_fraction`. */
export function stateForFraction(fraction: number): GradeState {
  if (fraction < FRACTION_EPSILON) return GradeState.GradedWrong;
  if (fraction > 1 - FRACTION_EPSILON) return GradeState.GradedRight;
  return GradeState.GradedPartial;
}

export function isGraded(state: GradeState): boolean {
  return (
    state === GradeState.GradedRight ||
    state === GradeState.GradedPartial ||
    state === GradeState.GradedWrong
  );
}

/**
 * Какой из комбинированных отзывов показывать: `correct`, `partiallyCorrect`,
 * `incorrect` или `undefined` (никакой).
 */
export function feedbackClass(
  state: GradeState,
): "correct" | "partiallyCorrect" | "incorrect" | undefined {
  switch (state) {
    case GradeState.GradedRight:
      return "correct";
    case GradeState.GradedPartial:
      return "partiallyCorrect";
    case GradeState.GradedWrong:
    case GradeState.GaveUp:
      return "incorrect";
    default:
      return undefined;
  }
}
