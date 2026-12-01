export const TRANSLATION_TARGETS = {
  "zh-CN": { label: "简体中文", name: "Simplified Chinese" },
  "zh-TW": { label: "繁體中文", name: "Traditional Chinese" },
  en: { label: "English", name: "English" },
  ja: { label: "日本語", name: "Japanese" },
  ko: { label: "한국어", name: "Korean" },
} as const;

export type TranslationTarget = keyof typeof TRANSLATION_TARGETS;
export const DEFAULT_TRANSLATION_TARGET: TranslationTarget = "zh-CN";

export function isTranslationTarget(value: unknown): value is TranslationTarget {
  return typeof value === "string" && Object.hasOwn(TRANSLATION_TARGETS, value);
}
