type PageTranslationCommand = { type: "toggle-page"; hasKey: boolean; maxSourceLength: number };
type PageTranslationStatus = "on" | "off" | "needs-key" | "selection";

// Both files are injected as classic scripts into the same isolated world.
declare var transformAgentSelection: {
  open(maxLength: number): boolean;
  close(): boolean;
} | undefined;

type PageTranslationJob =
  | { type: "translate"; id: number; text: string }
  | { type: "cancel"; id: number };

type PageTranslationResult =
  | { id: number; translation: string }
  | { id: number; error: string };
