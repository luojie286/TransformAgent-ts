type PageTranslationCommand = { type: "toggle-page"; hasKey: boolean };
type PageTranslationStatus = "on" | "off" | "needs-key";

type PageTranslationJob =
  | { type: "translate"; id: number; text: string }
  | { type: "cancel"; id: number };

type PageTranslationResult =
  | { id: number; translation: string }
  | { id: number; error: string };
