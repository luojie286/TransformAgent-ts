/**
 * JSON file settings storage (the Python reference used QSettings, which on
 * Windows lives in the registry). One object of string values per file.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import type { SettingsStore } from "../core/settings.js";

export class JsonSettingsStore implements SettingsStore {
  private readonly filePath: string;
  private readonly values = new Map<string, string>();

  constructor(filePath: string) {
    this.filePath = filePath;
    if (existsSync(filePath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === "string") this.values.set(key, value);
          }
        }
      } catch {
        // An unreadable settings file behaves like an empty one; the next
        // save rewrites it.
      }
    }
  }

  read(key: string, defaultValue: string): string {
    return this.values.get(key) ?? defaultValue;
  }

  write(key: string, value: string): void {
    this.values.set(key, value);
  }

  /** Persist pending writes; false when the file cannot be written. */
  flush(): boolean {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const temporary = join(dirname(this.filePath), `.${Date.now()}.settings.tmp`);
      writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.values), null, 2));
      renameSync(temporary, this.filePath);
      return true;
    } catch {
      return false;
    }
  }
}
