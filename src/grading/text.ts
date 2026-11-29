/** Сравнение строк, подсчёт слов и упрощение HTML для сводок ответа. */

import { HTML_ENTITIES } from "./entities.js";
import { trim } from "./primitives.js";

const TextFormatPlain = 2;
const TextFormatWiki = 3;
const TextFormatMarkdown = 4;

const unescapedStars = /(?<!\\)\*+/;
const unescapedStar = /(?<!\\)\*/;
const regexpSpecial = /[\\^$.*+?()[\]{}|/]/g;

/**
 * `qtype_shortanswer_question::compare_string_with_wildcard`.
 *
 * `*` в шаблоне — любая последовательность символов, `\*` — сама звёздочка.
 * Ответ обрезается по краям, обе строки приводятся к NFC.
 */
export function compareStringWithWildcard(
  string: string,
  pattern: string,
  ignoreCase: boolean,
): boolean {
  const bits = pattern.normalize("NFC").split(unescapedStars);
  const source = bits
    .map((bit) => bit.replaceAll("\\*", "*").replace(regexpSpecial, "\\$&"))
    .join("[^\\n]*");
  const regexp = new RegExp(`^${source}$`, ignoreCase ? "iu" : "u");
  return regexp.test(trim(string.normalize("NFC")));
}

/**
 * Шаблон ответа → текст для показа: `*` превращаются в пробелы, `\*` — в
 * звёздочки (`qtype_shortanswer_question::clean_response`).
 */
export function cleanResponse(answer: string): string {
  return trim(
    answer
      .split(unescapedStar)
      .map((bit) => bit.replaceAll("\\*", "*"))
      .join(" "),
  );
}

const entityRe = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g;

/**
 * Раскрывает HTML-сущности с `;` на конце: числовые и именованные из
 * HTML 4.01 — как `html_entity_decode` в Moodle по умолчанию.
 */
export function decodeEntities(text: string): string {
  return text.replace(entityRe, (whole, body: string) => {
    const code = body.startsWith("#")
      ? body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10)
      : HTML_ENTITIES.get(body);
    return code !== undefined && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole;
  });
}

const tagRe = /<!--[\s\S]*?-->|<[^>]*>/g;
const blockEndRe = /<\/(?:p|div|li|tr|h[1-6]|table|ul|ol)\s*>|<br\s*\/?>/gi;

/**
 * Текст варианта ответа без разметки — для сводок вида «Правильный ответ: …».
 *
 * Упрощённая замена `html_to_text` из Moodle: теги убираются, сущности
 * раскрываются, пробельные символы схлопываются.
 */
export function htmlToText(text: string, format = 1): string {
  if (
    format === TextFormatPlain ||
    format === TextFormatMarkdown ||
    format === TextFormatWiki
  )
    return trim(text);
  const stripped = decodeEntities(
    text.replace(blockEndRe, " ").replace(tagRe, ""),
  );
  return stripped.replace(/\s+/g, " ").trim();
}

// \p{Z} и \p{Cc}, а также длинное и короткое тире — разделители слов в Moodle.
const wordSeparators = /[\p{Z}\p{Cc}—–]+/u;
const strayLt = /([\p{L}\p{N}_]|^|\s)<(?![^<>]*>)(?=[\p{L}\p{N}_])/gu;
const blockClose =
  /(<\/(?!a>|b>|del>|em>|i>|ins>|s>|small>|span>|strong>|sub>|sup>|u>)\w+>|<br>|<br\s*\/>)/g;

/** `count_words` из Moodle: число блоков символов между разделителями. */
export function countWords(string: string, format?: number): number {
  if (format === undefined || format === TextFormatPlain)
    string = string.replace(strayLt, "$1");
  string = string.replace(blockClose, "$1 ");
  string = decodeEntities(string.replace(tagRe, ""));
  return string.split(wordSeparators).filter((word) => word !== "").length;
}
