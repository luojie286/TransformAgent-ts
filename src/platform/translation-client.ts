import { net } from "electron";
import { TranslationClient } from "../core/translation.js";

export function createDesktopTranslationClient(): TranslationClient {
  // Use Electron's Chromium network stack to honor the host's proxy settings.
  return new TranslationClient({ fetch: (url, options) => net.fetch(url, options) });
}
