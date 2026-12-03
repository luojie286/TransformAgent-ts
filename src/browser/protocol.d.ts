type BrowserTranslationTarget = import("../core/translation-targets.js").TranslationTarget;

type PageTranslationCommand = {
  type: "toggle-page";
  hasKey: boolean;
  maxSourceLength: number;
  targetLanguage: BrowserTranslationTarget;
};
type PageTranslationStatus = "on" | "off" | "needs-key" | "selection";
type PageTranslationNotice = { type: "page-resumed" };

// Both files are injected as classic scripts into the same isolated world.
declare var transformAgentSelection: {
  open(maxLength: number, targetLanguage: BrowserTranslationTarget): boolean;
  close(): boolean;
} | undefined;

declare var transformAgentTranslationCache: {
  key(target: BrowserTranslationTarget, source: string, sourceLanguage?: string): string;
  get(key: string): string | undefined;
  set(key: string, text: string): void;
};

type PageTranslationJob =
  | {
    type: "translate";
    id: number;
    text: string;
    targetLanguage: BrowserTranslationTarget;
    sourceLanguage?: string;
  }
  | { type: "cancel"; id: number };

type PageTranslationOutcome = { translation: string } | { error: string };
type PageTranslationResult = { id: number } & (PageTranslationOutcome | { skipped: true });
