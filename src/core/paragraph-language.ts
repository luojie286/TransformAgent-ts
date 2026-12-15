import type { TranslationTarget } from "./translation-targets.js";

type ParagraphDecision = "skip" | "translate" | "detect-english" | "verify-english-tag";

const LATIN = /\p{Script=Latin}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const HAN = /\p{Script=Han}/u;

export function decideParagraphTranslation(
  source: string,
  sourceLanguage: string,
  target: TranslationTarget,
): ParagraphDecision {
  const letters = source.match(/\p{L}/gu);
  if (source.length < 2 || !letters) return "skip";

  const tag = sourceLanguage.trim().toLowerCase();
  const language = tag.split("-")[0];
  let latin = 0;
  let kana = 0;
  let hangul = 0;
  let han = 0;
  for (const letter of letters) {
    if (LATIN.test(letter)) latin++;
    else if (KANA.test(letter)) kana++;
    else if (HANGUL.test(letter)) hangul++;
    else if (HAN.test(letter)) han++;
  }

  const nonLatin = letters.length - latin;
  const majority = (count: number) => count * 2 > letters.length;
  // Allow technical words in Latin script while requiring enough evidence to
  // distinguish a paragraph from a foreign quote with one stray character.
  const substantialScript = (count: number) =>
    majority(count) || (count >= 3 && count * 2 > nonLatin && count * 4 >= letters.length);
  const japanese = majority(kana) || (substantialScript(kana + han) && (
    language === "ja" || (language !== "zh" && kana >= 2 && kana * 4 >= nonLatin)
  ));
  const korean = substantialScript(hangul);
  // A short Japanese heading may contain only one kana among many kanji.
  const chinese = majority(han) && kana === 0 && !korean && language !== "ja" && language !== "ko";
  const traditional = /^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(tag);

  switch (target) {
    case "zh-CN":
      return chinese && !traditional ? "skip" : "translate";
    case "zh-TW":
      return chinese && traditional ? "skip" : "translate";
    case "ja":
      return japanese ? "skip" : "translate";
    case "ko":
      return korean ? "skip" : "translate";
    case "en":
      if (!majority(latin)) return "translate";
      // A page-wide English tag can also cover foreign text.
      if (language === "en") return "verify-english-tag";
      return !language || language === "und" ? "detect-english" : "translate";
  }
}
