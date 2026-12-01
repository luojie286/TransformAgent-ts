/**
 * TransformAgent entry point. The tray keeps the app running with all
 * windows closed (the Python reference sets quitOnLastWindowClosed false).
 */

import { app } from "electron";
import { createDesktopTranslationClient } from "../platform/translation-client.js";
import { Workflow } from "./workflow.js";

async function main(): Promise<void> {
  // Windows toast notifications need an explicit AppUserModelID.
  app.setAppUserModelId("TransformAgent");
  await app.whenReady();
  const workflow = new Workflow({ client: createDesktopTranslationClient() });
  app.on("window-all-closed", () => {
    // Keep running in the tray until the user quits.
  });
  app.on("before-quit", () => workflow.close());
}

void main();
