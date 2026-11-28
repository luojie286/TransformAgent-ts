/** Shared paths for renderer pages, the preload script and the app icon. */

import { fileURLToPath } from "node:url";

export const preloadPath = fileURLToPath(new URL("./preload.cjs", import.meta.url));

export const iconPath = fileURLToPath(new URL("../../resources/icon.png", import.meta.url));

export function rendererPage(name: string): string {
  return fileURLToPath(new URL(`../renderer/${name}/index.html`, import.meta.url));
}
