/**
 * Формулы calculated-вопросов: проверка, вычисление и подстановка в текст.
 *
 * Moodle проверяет формулу (`qtype_calculated_find_formula_errors`) и затем
 * вычисляет её как выражение языка, на котором написан сам Moodle. Здесь
 * вместо этого — собственный разборщик того же подмножества выражений, с теми
 * же приоритетами операторов и правилами: `**` — степень (правоассоциативна,
 * сильнее унарного минуса), `%` — остаток от деления целых частей,
 * `a ? b : c` вычисляет только выбранную ветку, деление на ноль — ошибка.
 *
 * Не воспроизводятся различия целых и дробных чисел (все числа — double),
 * поэтому `===` и `!==` сравнивают как `==` и `!=`.
 */

import { FormulaError } from "../errors.js";
import {
  floatToText,
  isNumeric,
  parseNumericString,
  roundHalfUp,
  toFixedExact,
} from "./primitives.js";

export { FormulaError };

const placeholderPart = "[A-Za-z][A-Za-z0-9\\-_ \\t\\n\\r\\f\\v]*";
/** `{имя}` — переменная набора данных. */
export const PLACEHOLDER_REGEX = new RegExp(`\\{(${placeholderPart})\\}`, "g");
/** `{=формула}` в тексте вопроса или отзыва. */
export const FORMULAS_IN_TEXT_REGEX = new RegExp(
  `\\{=([^{}]*(?:\\{${placeholderPart}\\}[^{}]*)*)\\}`,
  "g",
);

/** Имена переменных `{x}` в порядке первого появления. */
export function findDatasetNames(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER_REGEX)].map((m) => m[1]!))];
}

export function findFormulas(text: string): string[] {
  return [...text.matchAll(FORMULAS_IN_TEXT_REGEX)].map((m) => m[1]!);
}

// -- проверка формулы ---------------------------------------------------------

const safeOperators = "\\-+/*%>:~<?=!";
const operatorOrNumber = `[${safeOperators}.0-9eE]`;
const functionCall = new RegExp(
  `(^|[${safeOperators},(])([a-z0-9_]*)\\((${operatorOrNumber}+` +
    `(,${operatorOrNumber}+((,${operatorOrNumber}+)+)?)?)?\\)`,
);
const leftover = new RegExp(`[^${safeOperators}.0-9eE]+`);

const oneArg = new Set([
  "abs",
  "acos",
  "acosh",
  "asin",
  "asinh",
  "atan",
  "atanh",
  "bindec",
  "ceil",
  "cos",
  "cosh",
  "decbin",
  "decoct",
  "deg2rad",
  "exp",
  "expm1",
  "floor",
  "is_finite",
  "is_infinite",
  "is_nan",
  "log10",
  "log1p",
  "octdec",
  "rad2deg",
  "sin",
  "sinh",
  "sqrt",
  "tan",
  "tanh",
]);
const oneOrTwoArgs = new Set(["log", "round"]);
const twoArgs = new Set(["atan2", "fmod", "pow"]);
const twoOrMoreArgs = new Set(["min", "max"]);

/**
 * Moodle считает пустыми и отсутствующий аргумент, и строку "0": поэтому,
 * например, `abs(0)` отвергается как функция без аргумента.
 */
function blank(value: string | undefined): boolean {
  return value === undefined || value === "" || value === "0";
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/** Ошибка в формуле или `null` (`qtype_calculated_find_formula_errors`). */
export function findFormulaErrors(formula: string | number): string | null {
  let text = typeof formula === "string" ? formula : floatToText(formula);
  for (const comment of ["//", "/*", "#", "<?", "?>"]) {
    if (text.includes(comment))
      return `Недопустимый синтаксис формулы, начиная с «${comment}»`;
  }

  text = text
    .replace(PLACEHOLDER_REGEX, "1.0")
    .replaceAll(" ", "")
    .toLowerCase();

  for (;;) {
    const match = functionCall.exec(text);
    if (!match) break;
    const [whole, prefix = "", name = "", args, more, third] = match;
    if (name === "") {
      if (!blank(more) || !args)
        return `Недопустимый синтаксис формулы, начиная с «${whole}»`;
    } else if (name === "pi") {
      if (args !== undefined) return `Функция ${name} не принимает аргументов`;
    } else if (oneArg.has(name)) {
      if (!blank(more) || blank(args))
        return `Функция ${name} принимает ровно один аргумент`;
    } else if (oneOrTwoArgs.has(name)) {
      if (!blank(third) || blank(args))
        return `Функция ${name} принимает один или два аргумента`;
    } else if (twoArgs.has(name)) {
      if (!blank(third) || blank(more))
        return `Функция ${name} принимает ровно два аргумента`;
    } else if (twoOrMoreArgs.has(name)) {
      if (blank(more))
        return `Функция ${name} принимает не меньше двух аргументов`;
    } else {
      return `Функция ${name} не поддерживается`;
    }

    text = prefix
      ? text.replaceAll(whole, prefix + "1.0")
      : text.replace(new RegExp(`^${escapeRegExp(name)}\\([^)]*\\)`), "1.0");
  }

  const rest = leftover.exec(text);
  return rest ? `Недопустимый синтаксис формулы, начиная с «${rest[0]}»` : null;
}

export function findFormulaErrorsInText(text: string): string | null {
  const errors = findFormulas(text)
    .map((formula) => findFormulaErrors(formula))
    .filter((error): error is string => error !== null);
  return errors.length ? errors.join(" ") : null;
}

// -- разбор и вычисление выражения ------------------------------------------

/** Строки дают только decbin/decoct и склейка «.». */
type Value = number | string;

interface Token {
  kind: "number" | "name" | "op" | "end";
  text: string;
  pos: number;
}

const tokenRe =
  /([ \t\n\r\v\f]+)|((?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?:[eE][+-]?[0-9]+)?)|([A-Za-z_][A-Za-z0-9_]*)|(===|!==|<=>|\*\*|==|!=|<>|<=|>=|<<|>>|\?\?|\+\+|--|[-+*/%<>!~?:().,=])/y;

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < expression.length) {
    tokenRe.lastIndex = pos;
    const match = tokenRe.exec(expression);
    if (!match)
      throw new FormulaError(
        `Недопустимый синтаксис формулы, начиная с «${expression.slice(pos)}»`,
      );
    if (match[2] !== undefined)
      tokens.push({ kind: "number", text: match[2], pos });
    else if (match[3] !== undefined)
      tokens.push({ kind: "name", text: match[3], pos });
    else if (match[4] !== undefined)
      tokens.push({ kind: "op", text: match[4], pos });
    pos = tokenRe.lastIndex;
  }
  tokens.push({ kind: "end", text: "", pos });
  return tokens;
}

type Node =
  | { kind: "number"; value: number }
  | { kind: "unary"; op: string; operand: Node }
  | { kind: "binary"; op: string; left: Node; right: Node }
  | { kind: "ternary"; condition: Node; then: Node; otherwise: Node }
  | { kind: "shortTernary"; condition: Node; otherwise: Node }
  | { kind: "coalesce"; left: Node; right: Node }
  | { kind: "call"; name: string; args: Node[] };

class Parser {
  private readonly tokens: Token[];
  private index = 0;

  constructor(private readonly expression: string) {
    this.tokens = tokenize(expression);
  }

  private get current(): Token {
    return this.tokens[this.index]!;
  }

  private error(): FormulaError {
    return new FormulaError(
      `Недопустимый синтаксис формулы, начиная с «${this.expression.slice(this.current.pos)}»`,
    );
  }

  private accept(...ops: string[]): string | null {
    const token = this.current;
    if (token.kind === "op" && ops.includes(token.text)) {
      this.index += 1;
      return token.text;
    }
    return null;
  }

  private expect(op: string): void {
    if (!this.accept(op)) throw this.error();
  }

  parse(): Node {
    const node = this.ternary();
    if (this.current.kind !== "end") throw this.error();
    return node;
  }

  private ternary(): Node {
    let node = this.coalesce();
    if (this.accept("?")) {
      if (this.accept(":")) {
        node = {
          kind: "shortTernary",
          condition: node,
          otherwise: this.coalesce(),
        };
      } else {
        const then = this.ternary();
        this.expect(":");
        node = {
          kind: "ternary",
          condition: node,
          then,
          otherwise: this.coalesce(),
        };
      }
      // Вложенный ?: без скобок не допускается.
      if (this.current.kind === "op" && this.current.text === "?")
        throw this.error();
    }
    return node;
  }

  private coalesce(): Node {
    const node = this.equality();
    if (this.accept("??"))
      return { kind: "coalesce", left: node, right: this.coalesce() };
    return node;
  }

  private equality(): Node {
    const ops = ["==", "!=", "===", "!==", "<>", "<=>"];
    let node = this.comparison();
    const op = this.accept(...ops);
    if (op) {
      node = { kind: "binary", op, left: node, right: this.comparison() };
      // Сравнения не объединяются в цепочку.
      if (this.accept(...ops)) throw this.error();
    }
    return node;
  }

  private comparison(): Node {
    const ops = ["<", "<=", ">", ">="];
    let node = this.concat();
    const op = this.accept(...ops);
    if (op) {
      node = { kind: "binary", op, left: node, right: this.concat() };
      if (this.accept(...ops)) throw this.error();
    }
    return node;
  }

  private concat(): Node {
    let node = this.shift();
    while (this.accept("."))
      node = { kind: "binary", op: ".", left: node, right: this.shift() };
    return node;
  }

  private shift(): Node {
    let node = this.additive();
    for (let op = this.accept("<<", ">>"); op; op = this.accept("<<", ">>"))
      node = { kind: "binary", op, left: node, right: this.additive() };
    return node;
  }

  private additive(): Node {
    let node = this.multiplicative();
    for (let op = this.accept("+", "-"); op; op = this.accept("+", "-"))
      node = { kind: "binary", op, left: node, right: this.multiplicative() };
    return node;
  }

  private multiplicative(): Node {
    let node = this.negation();
    for (
      let op = this.accept("*", "/", "%");
      op;
      op = this.accept("*", "/", "%")
    )
      node = { kind: "binary", op, left: node, right: this.negation() };
    return node;
  }

  private negation(): Node {
    if (this.accept("!"))
      return { kind: "unary", op: "!", operand: this.negation() };
    return this.unary();
  }

  private unary(): Node {
    const op = this.accept("-", "+", "~");
    if (op) return { kind: "unary", op, operand: this.unary() };
    if (this.accept("!"))
      return { kind: "unary", op: "!", operand: this.unary() };
    return this.power();
  }

  private power(): Node {
    const node = this.primary();
    if (this.accept("**"))
      return { kind: "binary", op: "**", left: node, right: this.unary() };
    return node;
  }

  private primary(): Node {
    const token = this.current;
    if (token.kind === "number") {
      this.index += 1;
      return { kind: "number", value: this.numberLiteral(token.text) };
    }
    if (token.kind === "name") {
      this.index += 1;
      const name = token.text.toLowerCase();
      this.expect("(");
      const args: Node[] = [];
      if (!this.accept(")")) {
        args.push(this.ternary());
        while (this.accept(",")) args.push(this.ternary());
        this.expect(")");
      }
      if (!functions.has(name))
        throw new FormulaError(`Функция ${name} не поддерживается`);
      return { kind: "call", name, args };
    }
    if (this.accept("(")) {
      const node = this.ternary();
      this.expect(")");
      return node;
    }
    throw this.error();
  }

  private numberLiteral(text: string): number {
    if (/^[0-9]+$/.test(text) && text.length > 1 && text[0] === "0") {
      // Целое с ведущим нулём записано в восьмеричной системе.
      if (/[89]/.test(text)) throw this.error();
      return Number(BigInt(`0o${text.slice(1)}`));
    }
    return Number(text);
  }
}

// -- приведение значений -----------------------------------------------------

function toNumber(value: Value): number {
  if (typeof value === "string") {
    const number = parseNumericString(value);
    if (number === undefined)
      throw new FormulaError(`Нечисловое значение в формуле: «${value}»`);
    return number;
  }
  return value;
}

/** Целая часть числа как 64-битное целое (вне диапазона — по модулю 2**64). */
function toInt(value: Value): bigint {
  const number = toNumber(value);
  if (!Number.isFinite(number)) return 0n;
  return BigInt.asIntN(64, BigInt(Math.trunc(number)));
}

function toText(value: Value): string {
  return typeof value === "string" ? value : floatToText(value);
}

function truthy(value: Value): boolean {
  if (typeof value === "string") return value !== "" && value !== "0";
  return value !== 0;
}

function compare(left: Value, right: Value): number {
  if (isNumeric(left) && isNumeric(right)) {
    const a = toNumber(left);
    const b = toNumber(right);
    return Number(a > b) - Number(a < b);
  }
  const a = toText(left);
  const b = toText(right);
  return Number(a > b) - Number(a < b);
}

// -- функции ------------------------------------------------------------------

function power(base: number, exponent: number): number {
  // Как в C: 1 в любой степени и −1 в бесконечной — это 1.
  if (
    base === 1 ||
    (base === -1 && !Number.isFinite(exponent) && !Number.isNaN(exponent))
  )
    return 1;
  return Math.pow(base, exponent);
}

function fromBase(digits: string, radix: 2 | 8, value: Value): number {
  const text = [...toText(value)].filter((ch) => digits.includes(ch)).join("");
  if (!text) return 0;
  return Number(BigInt(`${radix === 2 ? "0b" : "0o"}${text}`));
}

function toBase(value: Value, radix: 2 | 8): string {
  return BigInt.asUintN(64, toInt(value)).toString(radix);
}

function minMax(pick: (comparison: number) => boolean) {
  return (...args: Value[]): Value => {
    let best = args[0]!;
    for (const arg of args.slice(1)) if (pick(compare(arg, best))) best = arg;
    return best;
  };
}

type Fn = (...args: never[]) => Value;
interface FunctionSpec {
  fn: Fn;
  min: number;
  max: number;
  /** Принимает значения как есть (иначе — приведённые к числу). */
  raw: boolean;
}

const numeric = (
  fn: (...args: number[]) => number,
  min = 1,
  max = min,
): FunctionSpec => ({
  fn: fn as Fn,
  min,
  max,
  raw: false,
});
const rawValues = (
  fn: (...args: Value[]) => Value,
  min = 1,
  max = min,
): FunctionSpec => ({
  fn: fn as Fn,
  min,
  max,
  raw: true,
});

const functions = new Map<string, FunctionSpec>([
  ["abs", numeric(Math.abs)],
  ["acos", numeric(Math.acos)],
  ["acosh", numeric(Math.acosh)],
  ["asin", numeric(Math.asin)],
  ["asinh", numeric(Math.asinh)],
  ["atan", numeric(Math.atan)],
  ["atanh", numeric(Math.atanh)],
  ["bindec", rawValues((v) => fromBase("01", 2, v))],
  // `+ 0` превращает -0 в 0: целая часть не бывает отрицательным нулём.
  ["ceil", numeric((x) => Math.ceil(x) + 0)],
  ["cos", numeric(Math.cos)],
  ["cosh", numeric(Math.cosh)],
  ["decbin", rawValues((v) => toBase(v, 2))],
  ["decoct", rawValues((v) => toBase(v, 8))],
  ["deg2rad", numeric((x) => (x / 180) * Math.PI)],
  ["exp", numeric(Math.exp)],
  ["expm1", numeric(Math.expm1)],
  ["floor", numeric((x) => Math.floor(x) + 0)],
  ["is_finite", numeric((x) => Number(Number.isFinite(x)))],
  [
    "is_infinite",
    numeric((x) => Number(!Number.isFinite(x) && !Number.isNaN(x))),
  ],
  ["is_nan", numeric((x) => Number(Number.isNaN(x)))],
  ["log10", numeric(Math.log10)],
  ["log1p", numeric(Math.log1p)],
  ["octdec", rawValues((v) => fromBase("01234567", 8, v))],
  ["rad2deg", numeric((x) => (x / Math.PI) * 180)],
  ["sin", numeric(Math.sin)],
  ["sinh", numeric(Math.sinh)],
  ["sqrt", numeric(Math.sqrt)],
  ["tan", numeric(Math.tan)],
  ["tanh", numeric(Math.tanh)],
  [
    "log",
    numeric(
      (x, base) => {
        if (base === undefined) return Math.log(x);
        if (base <= 0 || base === 1) return NaN;
        return Math.log(x) / Math.log(base);
      },
      1,
      2,
    ),
  ],
  [
    "round",
    numeric((x, places = 0) => roundHalfUp(x, Number(toInt(places))), 1, 2),
  ],
  ["atan2", numeric(Math.atan2, 2)],
  ["fmod", numeric((x, y) => x % y, 2)],
  ["pow", numeric(power, 2)],
  [
    "min",
    rawValues(
      minMax((c) => c < 0),
      2,
      Infinity,
    ),
  ],
  [
    "max",
    rawValues(
      minMax((c) => c > 0),
      2,
      Infinity,
    ),
  ],
  ["pi", numeric(() => Math.PI, 0)],
]);

// -- вычисление ---------------------------------------------------------------

function evaluate(node: Node): Value {
  switch (node.kind) {
    case "number":
      return node.value;
    case "unary":
      return unary(node.op, evaluate(node.operand));
    case "binary":
      return binary(node.op, evaluate(node.left), evaluate(node.right));
    case "ternary":
      return evaluate(
        truthy(evaluate(node.condition)) ? node.then : node.otherwise,
      );
    case "shortTernary": {
      const condition = evaluate(node.condition);
      return truthy(condition) ? condition : evaluate(node.otherwise);
    }
    case "coalesce":
      return evaluate(node.left);
    case "call": {
      const spec = functions.get(node.name)!;
      const args = node.args.map(evaluate);
      if (args.length < spec.min || args.length > spec.max)
        throw new FormulaError(
          `Неверное число аргументов функции ${node.name}`,
        );
      const values = spec.raw ? args : args.map(toNumber);
      const result = (spec.fn as (...args: Value[]) => Value)(...values);
      return typeof result === "string" ? result : Number(result);
    }
  }
}

function unary(op: string, value: Value): Value {
  if (op === "!") return truthy(value) ? 0 : 1;
  if (op === "~") {
    if (typeof value === "string")
      throw new FormulaError("Оператор ~ неприменим к строке");
    return Number(BigInt.asIntN(64, ~toInt(value)));
  }
  const number = toNumber(value);
  return op === "-" ? -number : number;
}

function binary(op: string, left: Value, right: Value): Value {
  switch (op) {
    case ".":
      return toText(left) + toText(right);
    case "==":
    case "===":
      return Number(compare(left, right) === 0);
    case "!=":
    case "!==":
    case "<>":
      return Number(compare(left, right) !== 0);
    case "<":
      return Number(compare(left, right) < 0);
    case "<=":
      return Number(compare(left, right) <= 0);
    case ">":
      return Number(compare(left, right) > 0);
    case ">=":
      return Number(compare(left, right) >= 0);
    case "<=>":
      return compare(left, right);
    case "<<":
    case ">>": {
      const value = toInt(left);
      const count = toInt(right);
      if (count < 0n)
        throw new FormulaError("Сдвиг на отрицательное число разрядов");
      if (count >= 64n) return op === "<<" || value >= 0n ? 0 : -1;
      return Number(
        op === "<<" ? BigInt.asIntN(64, value << count) : value >> count,
      );
    }
    case "%": {
      const dividend = toInt(left);
      const divisor = toInt(right);
      if (divisor === 0n) throw new FormulaError("Остаток от деления на ноль");
      return Number(dividend % divisor);
    }
  }
  const a = toNumber(left);
  const b = toNumber(right);
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      if (b === 0) throw new FormulaError("Деление на ноль");
      return a / b;
    case "**":
      return power(a, b);
  }
  throw new FormulaError(`Неизвестный оператор ${op}`);
}

/** Вычисляет выражение без переменных: `"(3.0)*(2)+1"` → `7`. */
export function evaluateFormula(expression: string): number {
  return toNumber(evaluate(new Parser(expression).parse()));
}

// -- подстановка значений (qtype_calculated_variable_substituter) -------------

export type Values = Readonly<Record<string, number | string>>;

function checkValues(values: Values): void {
  for (const [name, value] of Object.entries(values)) {
    if (!isNumeric(value))
      throw new FormulaError(
        `Значение {${name}} = «${value}» не является числом`,
      );
  }
}

function raw(value: number | string): string {
  return typeof value === "string" ? value : floatToText(value);
}

/** Значение формулы `{a} * {b}` при заданных переменных. */
export function calculate(expression: string, values: Values): number {
  checkValues(values);
  const error = findFormulaErrors(expression);
  if (error) throw new FormulaError(error);
  for (const [name, value] of Object.entries(values))
    expression = expression.replaceAll(`{${name}}`, `(${raw(value)})`);
  const missing = findDatasetNames(expression);
  if (missing.length)
    throw new FormulaError(
      `Недопустимый синтаксис формулы, начиная с «{${missing[0]}}»`,
    );
  return evaluateFormula(expression);
}

/**
 * Число для показа (`qtype_calculated_variable_substituter::format_float`).
 *
 * @param length число знаков после запятой (`format = 1`) или значащих цифр
 *   (`format = 2`); без `length` и `format` число выводится как есть.
 */
export function formatFloat(
  x: number | string,
  length: number | null = null,
  format: number | string | null = null,
  decsep = ".",
): string {
  const number = typeof x === "string" ? toNumber(x) : x;
  let text: string;
  if (Number.isNaN(number)) text = "NAN";
  else if (!Number.isFinite(number)) text = number < 0 ? "-INF" : "INF";
  else if (length !== null && format !== null) {
    if (String(format) === "1") text = toFixedExact(number, Number(length));
    else if (number) text = significantFigures(number, Number(length));
    else text = "0";
  } else text = raw(x);
  return text.replaceAll(".", decsep);
}

function significantFigures(x: number, length: number): string {
  let answer = Math.abs(x);
  const sign = x < 0 ? "-" : "";

  // Приводим к виду 0.[1-9][0-9]* ...
  let p10 = 0;
  while (answer < 1) {
    p10 -= 1;
    answer *= 10;
  }
  while (answer >= 1) {
    p10 += 1;
    answer /= 10;
  }
  // ... и округляем до нужной длины.
  answer = roundHalfUp(answer, length);
  if (answer >= 1) {
    // Округлили до 1.0 — возвращаемся к виду 0.[1-9]...
    p10 += 1;
    answer /= 10;
  }

  const padding = "0".repeat(41) + "x";
  if (-2 > p10 || 4 < p10) {
    // Экспоненциальная запись.
    p10 -= 1;
    const exponent = `e${p10}`;
    answer *= 10;
    if (length === 1) return sign + floatToText(answer) + exponent;
    let text = floatToText(answer);
    text += (text.length === 1 ? "." : "") + padding;
    return sign + text.slice(0, length + 1) + exponent;
  }

  answer *= Number(`1e${p10}`);
  if (0.1 <= answer / Number(`1e${length}`)) return sign + floatToText(answer);
  let text = floatToText(answer);
  text += (/^[0-9]*$/.test(text) ? "." : "") + padding;
  const okLength = length + (p10 < 1 ? 2 - p10 : 1);
  return sign + text.slice(0, okLength);
}

/** Подставляет `{=формула}` и `{переменная}` в текст. */
export function replaceExpressionsInText(
  text: string,
  values: Values,
  length: number | null = null,
  format: number | string | null = null,
  decsep = ".",
): string {
  checkValues(values);
  text = text.replace(FORMULAS_IN_TEXT_REGEX, (_, formula: string) =>
    formatFloat(calculate(formula, values), length, format, decsep),
  );
  for (const [name, value] of Object.entries(values))
    text = text.replaceAll(`{${name}}`, formatFloat(value, null, null, decsep));
  return text;
}
