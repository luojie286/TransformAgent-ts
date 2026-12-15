import { expect, it } from "vitest";
import { decideParagraphTranslation } from "../src/core/paragraph-language.js";

it.each([
  ["untagged Japanese headline", "日本銀行が金融政策決定会合で利上げを決定", "", "zh-CN", "translate"],
  ["untagged Japanese headline with one kana", "東京都知事選挙の結果発表", "", "zh-CN", "translate"],
  ["Korean with programming terms", "React 컴포넌트에서 useState hook 사용법", "ko", "ko", "skip"],
  ["English with one Hangul letter", "English text with one 한 character", "ko", "ko", "translate"],
  ["English with one kana", "English text with one あ character", "ja", "ja", "translate"],
  ["Traditional Chinese to Simplified", "這是一段繁體中文的段落內容", "zh-Hant", "zh-CN", "translate"],
  ["tagged Traditional Chinese", "這是一段繁體中文的段落內容", "zh-Hant", "zh-TW", "skip"],
  ["untagged Han with Simplified target", "这是一段汉字正文", "", "zh-CN", "skip"],
  ["untagged Han with Traditional target", "这是一段汉字正文", "", "zh-TW", "translate"],
  ["English with a regional tag", "This is an English paragraph.", "en-US", "en", "verify-english-tag"],
  ["untagged Latin text with English target", "This is an English paragraph.", "", "en", "detect-english"],
  ["tagged Spanish with English target", "Este es un párrafo en español.", "es", "en", "translate"],
] as const)("decides whether to translate %s", (_scenario, source, sourceLanguage, target, expected) => {
  expect(decideParagraphTranslation(source, sourceLanguage, target)).toBe(expected);
});
