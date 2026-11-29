import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ChordState, Shortcut } from "../src/core/hotkey.js";
import { CredentialError } from "../src/core/settings.js";
import { WindowsCredentialStore } from "../src/platform/credentials.js";
import { WindowsEnvironment } from "../src/platform/environment.js";
import { KeyboardHook } from "../src/platform/keyboard.js";
import { JsonSettingsStore } from "../src/platform/settings-store.js";

const isWindows = process.platform === "win32";

describe("JsonSettingsStore", () => {
  it("persists values across reloads", () => {
    const directory = mkdtempSync(join(tmpdir(), "transformagent-settings-"));
    try {
      const path = join(directory, "settings.json");
      const store = new JsonSettingsStore(path);
      expect(store.read("model", "deepseek-flash")).toBe("deepseek-flash");
      store.write("model", "deepseek-reasoner");
      expect(store.flush()).toBe(true);
      const reloaded = new JsonSettingsStore(path);
      expect(reloaded.read("model", "")).toBe("deepseek-reasoner");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!isWindows)("Windows credential manager", () => {
  const store = new WindowsCredentialStore();
  const service = `TransformAgent-Test-${process.pid}`;
  const account = "https://example.invalid/chat/completions";
  const secondAccount = "second@https://example.invalid/chat/completions";

  afterAll(() => {
    for (const name of [account, secondAccount]) {
      try {
        store.delete(service, name);
      } catch {
        // The test bodies clean up after themselves.
      }
    }
  });

  it("round-trips a password like python-keyring", () => {
    try {
      expect(store.get(service, account)).toBeNull();
      store.set(service, account, "synthetic-key");
      expect(store.get(service, account)).toBe("synthetic-key");
    } finally {
      store.delete(service, account);
    }
    expect(store.get(service, account)).toBeNull();
  });

  it("keeps colliding accounts under compound targets", () => {
    try {
      store.set(service, account, "first-key");
      store.set(service, secondAccount, "second-key");
      expect(store.get(service, account)).toBe("first-key");
      expect(store.get(service, secondAccount)).toBe("second-key");
    } finally {
      for (const name of [account, secondAccount]) {
        try {
          store.delete(service, name);
        } catch {
          // Cleaned below.
        }
      }
    }
    expect(store.get(service, account)).toBeNull();
  });

  it("reports deleting a missing credential", () => {
    expect(() => store.delete(service, "nobody")).toThrowError(CredentialError);
  });
});

describe.skipIf(!isWindows)("Windows user environment", () => {
  it("reads user-scoped variables without throwing", () => {
    const environment = new WindowsEnvironment();
    expect(typeof environment.userGet("Path")).toBe("string");
    expect(environment.userGet("TransformAgent-Missing-Variable")).toBe("");
  });
});

describe.skipIf(!isWindows)("keyboard chord hook", () => {
  it("registers the low-level hook callback and removes it cleanly", () => {
    // Regression: koffi.register requires a pointer-to-prototype type; the
    // wrong type made every chord shortcut save fail silently.
    const hook = new KeyboardHook();
    hook.arm(new ChordState(Shortcut.parse("Alt+A+S")), () => {});
    expect(hook.install()).toBe(true);
    expect(hook.install()).toBe(true);
    hook.close();
  });
});
