import { net } from "electron";
import { endpointUrl, InvalidSettingError } from "../core/settings.js";
import { TranslationClient, TranslationTransportError } from "../core/translation.js";

export function createDesktopTranslationClient(): TranslationClient {
  // Use Electron's Chromium network stack to honor the host's proxy settings.
  return new TranslationClient({
    fetch: async (url, options) => {
      try {
        // The client already receives a complete endpoint. Reuse the settings
        // allowlist here because net.fetch can also open non-HTTP protocols.
        endpointUrl(url);
        return await net.fetch(url, options);
      } catch (error) {
        if (error instanceof InvalidSettingError) throw new TranslationTransportError(error.message);
        if (error instanceof Error && error.message === "Redirect was cancelled") {
          throw new TranslationTransportError("翻译服务返回了重定向，请检查接口地址。");
        }
        throw error;
      }
    },
  });
}
