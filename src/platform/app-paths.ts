/** Application file locations for development and the packaged build. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * OCR model directory: `models/` at the project root in development, or the
 * resources directory of the packaged build (like the Python reference's
 * `sys._MEIPASS` layout).
 */
export function modelDirectory(): string {
  const development = fileURLToPath(new URL("../../models", import.meta.url));
  if (existsSync(development)) return development;
  return join(process.resourcesPath, "models");
}
