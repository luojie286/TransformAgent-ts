type BrowserTranslationTarget = import("../core/translation-targets.js").TranslationTarget;

type PageTranslationCommand = {
  type: "toggle-page";
  hasKey: boolean;
  maxSourceLength: number;
  targetLanguage: BrowserTranslationTarget;
};
type PageTranslationStatus = "on" | "off" | "needs-key" | "selection";

// Both files are injected as classic scripts into the same isolated world.
declare var transformAgentSelection: {
  open(maxLength: number, targetLanguage: BrowserTranslationTarget): boolean;
  close(): boolean;
} | undefined;

type PageTranslationJob =
  | { type: "translate"; id: number; text: string; targetLanguage: BrowserTranslationTarget }
  | { type: "cancel"; id: number };

type PageTranslationResult =
  | { id: number; translation: string }
  | { id: number; error: string };
