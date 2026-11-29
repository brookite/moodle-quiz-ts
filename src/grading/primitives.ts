/**
 * Низкоуровневые преобразования, от которых зависит результат оценивания.
 *
 * Moodle сравнивает и выводит числа по своим правилам: число превращается в
 * строку с 14 значащими цифрами, половина при округлении уходит от нуля,
 * числовая строка допускает пробелы по краям. Чтобы оценки совпадали с
 * Moodle (и с moodle-quiz-python), здесь повторены именно эти правила.
 */

/** Символы, которые Moodle снимает с краёв ответа. */
export const TRIM_CHARS = " \t\n\r\0\x0b";

const trimRe = /^[ \t\n\r\0\x0b]+|[ \t\n\r\0\x0b]+$/g;

export function trim(value: string): string {
  return value.replace(trimRe, "");
}

const numericRe =
  /^[ \t\n\r\v\f]*[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[ \t\n\r\v\f]*$/;
const numberPrefixRe =
  /^[ \t\n\r\v\f]*[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/;

/** Число или числовая строка (без hex-записи, `Infinity`, `_` и т. п.). */
export function isNumeric(value: unknown): boolean {
  if (typeof value === "number") return true;
  return typeof value === "string" && numericRe.test(value);
}

/** Числовая строка → число; `undefined`, если строка не числовая. */
export function parseNumericString(value: string): number | undefined {
  return numericRe.test(value) ? Number(value.trim()) : undefined;
}

/**
 * Число в начале строки, как при приведении строки к числу в Moodle:
 * `"0,5"` → `0`, `"12abc"` → `12`, `"abc"` → `0`.
 */
export function numberPrefix(value: string): number {
  const match = numberPrefixRe.exec(value);
  return match ? Number(match[0].trim()) : 0;
}

// -- точная десятичная запись double ------------------------------------------

/** `|x| = digits / 10^scale` точно. */
function decompose(x: number): [bigint, number] {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const high = view.getUint32(0);
  const low = view.getUint32(4);
  const biased = (high >>> 20) & 0x7ff;
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
  let exponent: number;
  if (biased === 0) {
    exponent = -1074;
  } else {
    mantissa |= 1n << 52n;
    exponent = biased - 1075;
  }
  if (exponent >= 0) return [mantissa << BigInt(exponent), 0];
  return [mantissa * 5n ** BigInt(-exponent), -exponent];
}

/** Отбросить `drop` младших десятичных разрядов, половина — к чётному. */
function dropDigitsHalfEven(value: bigint, drop: number): bigint {
  if (drop <= 0) return value * 10n ** BigInt(-drop);
  const divisor = 10n ** BigInt(drop);
  let quotient = value / divisor;
  const remainder = value % divisor;
  const half = divisor / 2n;
  if (remainder > half || (remainder === half && quotient % 2n === 1n))
    quotient += 1n;
  return quotient;
}

function isNegative(x: number): boolean {
  return x < 0 || Object.is(x, -0);
}

/** `x` с `digits` знаками после запятой — как `f"{x:.{digits}f}"` в Python. */
export function toFixedExact(x: number, digits: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  const [value, scale] = decompose(x);
  const rounded = dropDigitsHalfEven(value, scale - digits)
    .toString()
    .padStart(digits + 1, "0");
  const whole = rounded.slice(0, rounded.length - digits);
  const fraction = rounded.slice(rounded.length - digits);
  return (isNegative(x) ? "-" : "") + whole + (digits ? `.${fraction}` : "");
}

/** Мантисса и порядок с `digits` знаками — как `f"{x:.{digits}e}"` в Python. */
function toExponentialParts(x: number, digits: number): [string, number] {
  const [value, scale] = decompose(x);
  if (value === 0n) return ["0" + (digits ? "." + "0".repeat(digits) : ""), 0];
  const length = value.toString().length;
  let exponent = length - 1 - scale;
  let rounded = dropDigitsHalfEven(value, length - (digits + 1)).toString();
  if (rounded.length > digits + 1) {
    rounded = rounded.slice(0, digits + 1);
    exponent += 1;
  }
  const mantissa =
    rounded[0]! + (digits ? "." + rounded.slice(1).padEnd(digits, "0") : "");
  return [(isNegative(x) ? "-" : "") + mantissa, exponent];
}

/**
 * Строковая запись числа с `precision` значащими цифрами.
 *
 * `0.1 + 0.2` → `"0.3"`, `1e-5` → `"1.0E-5"`, `1e15` → `"1.0E+15"`, `12` → `"12"`.
 */
export function floatToText(x: number, precision = 14): string {
  if (Number.isNaN(x)) return "NAN";
  if (!Number.isFinite(x)) return x > 0 ? "INF" : "-INF";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  let [mantissa, exponent] = toExponentialParts(x, precision - 1);
  if (exponent < -4 || exponent >= precision) {
    if (mantissa.includes(".")) mantissa = mantissa.replace(/\.?0+$/, "");
    if (!mantissa.includes(".")) mantissa += ".0";
    return `${mantissa}E${exponent >= 0 ? "+" : "-"}${Math.abs(exponent)}`;
  }
  let text = toFixedExact(x, Math.max(0, precision - 1 - exponent));
  if (text.includes(".")) text = text.replace(/\.?0+$/, "");
  return text;
}

const reprRe = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;

/**
 * Округление до `places` знаков, половина — от нуля, по десятичной записи.
 *
 * `roundHalfUp(1.005, 2)` даёт `1.01`, а не `1`, как получилось бы при
 * наивном `Math.round(x * 100) / 100`.
 */
export function roundHalfUp(value: number, places = 0): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const match = reprRe.exec(String(value));
  if (!match) return value;
  const [, sign, whole, fraction = "", exp = "0"] = match;
  const digits = BigInt(whole! + fraction);
  const scale = fraction.length - Number(exp);
  if (scale <= places) return value;
  const divisor = 10n ** BigInt(scale - places);
  let quotient = digits / divisor;
  if ((digits % divisor) * 2n >= divisor) quotient += 1n;
  const result = Number(`${sign}${quotient}e${-places}`);
  return result === 0 ? (value < 0 ? -0 : 0) : result;
}
