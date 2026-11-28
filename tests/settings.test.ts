import { describe, expect, it } from "vitest";
import {
  CredentialError,
  InvalidSettingError,
  Settings,
  StoreError,
  endpointUrl,
  environmentKey,
  type CredentialStore,
  type Environment,
  type SettingsStore,
} from "../src/core/settings.js";

class FakeStore implements SettingsStore {
  readonly data = new Map<string, string>();
  flushFails = false;

  read(key: string, defaultValue: string): string {
    return this.data.get(key) ?? defaultValue;
  }

  write(key: string, value: string): void {
    this.data.set(key, value);
  }

  flush(): boolean {
    return !this.flushFails;
  }
}

class FakeCredentials implements CredentialStore {
  readonly data = new Map<string, string>();

  get(service: string, account: string): string | null {
    return this.data.get(`${service}\u0000${account}`) ?? null;
  }

  set(service: string, account: string, password: string): void {
    this.data.set(`${service}\u0000${account}`, password);
  }
}

function fakeEnv(
  processVars: Record<string, string> = {},
  userVars: Record<string, string> = {},
): Environment {
  return {
    get: (name) => processVars[name],
    userGet: (name) => userVars[name] ?? "",
  };
}

function makeSettings(
  processVars: Record<string, string> = {},
  options: {
    store?: FakeStore;
    credentials?: FakeCredentials;
    userVars?: Record<string, string>;
  } = {},
) {
  const store = options.store ?? new FakeStore();
  const credentials = options.credentials ?? new FakeCredentials();
  return {
    settings: new Settings({
      store,
      credentials,
      env: fakeEnv(processVars, options.userVars),
    }),
    store,
    credentials,
  };
}

describe("endpointUrl", () => {
  it.each([
    ["https://api.deepseek.com", "https://api.deepseek.com/chat/completions"],
    ["https://api.deepseek.com/v1/", "https://api.deepseek.com/v1/chat/completions"],
    ["https://api.deepseek.com/chat/completions", "https://api.deepseek.com/chat/completions"],
    ["http://localhost:8000/v1", "http://localhost:8000/v1/chat/completions"],
    ["http://127.0.0.1:8000/v1", "http://127.0.0.1:8000/v1/chat/completions"],
    ["http://[::1]:8000/v1", "http://[::1]:8000/v1/chat/completions"],
  ])("accepts %s", (value, expected) => {
    expect(endpointUrl(value)).toBe(expected);
  });

  it.each([
    "http://example.com/v1",
    "ftp://example.com",
    "https://user:pass@example.com",
    "https://example.com?x=1",
    "https://example.com#fragment",
    "not a url",
    "",
    "https://",
  ])("rejects %j", (value) => {
    expect(() => endpointUrl(value)).toThrowError(InvalidSettingError);
  });
});

describe("environmentKey", () => {
  it("prefers the process environment and falls back to the user-scoped value", () => {
    const env = fakeEnv({ KEY: " process " }, { KEY: "user", OTHER: " user value " });
    expect(environmentKey("KEY", env)).toBe("process");
    expect(environmentKey("OTHER", env)).toBe("user value");
    expect(environmentKey("MISSING", env)).toBe("");
  });
});

describe("Settings.config", () => {
  it("sends the DeepSeek environment key only to the official endpoint", () => {
    const first = makeSettings({
      DEEPSEEK_API_KEY: "synthetic-deepseek-key",
      TRANSFORMAGENT_API_URL: "https://api.deepseek.com/v1",
    });
    expect(first.settings.config().key).toBe("synthetic-deepseek-key");
    const second = makeSettings({
      DEEPSEEK_API_KEY: "synthetic-deepseek-key",
      TRANSFORMAGENT_API_URL: "https://example.com/v1",
    });
    expect(second.settings.config().key).toBe("");
  });

  it("scopes environment credentials to their providers", () => {
    const bailian = makeSettings({
      QWEN_API_KEY: "synthetic-qwen-key",
      TRANSFORMAGENT_API_URL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
    expect(bailian.settings.config().key).toBe("synthetic-qwen-key");
  });

  it("reads the stored endpoint credential only without an override", () => {
    const credentials = new FakeCredentials();
    credentials.set("TransformAgent", "https://api.deepseek.com/chat/completions", "stored-key");
    const plain = makeSettings({}, { credentials });
    expect(plain.settings.config()).toEqual({
      endpoint: "https://api.deepseek.com/chat/completions",
      model: "deepseek-flash",
      key: "stored-key",
    });
    const overridden = makeSettings({ TRANSFORMAGENT_API_URL: "https://example.com/v1" }, { credentials });
    expect(overridden.settings.config().key).toBe("");
  });

  it("lets model and key overrides win and trims the key", () => {
    const { settings } = makeSettings({
      TRANSFORMAGENT_API_URL: "https://api.deepseek.com/v1",
      TRANSFORMAGENT_MODEL: "deepseek-reasoner",
      TRANSFORMAGENT_API_KEY: "  spaced-key  ",
    });
    expect(settings.config()).toEqual({
      endpoint: "https://api.deepseek.com/v1/chat/completions",
      model: "deepseek-reasoner",
      key: "spaced-key",
    });
  });

  it("uses the user-scoped value when the process environment is stale", () => {
    const { settings } = makeSettings(
      { TRANSFORMAGENT_API_URL: "https://api.deepseek.com/v1" },
      { userVars: { DEEPSEEK_API_KEY: "user-scoped-key" } },
    );
    expect(settings.config().key).toBe("user-scoped-key");
  });
});

describe("Settings.save", () => {
  it("normalizes the endpoint and stores the key per endpoint", () => {
    const { settings, store, credentials } = makeSettings();
    settings.save("https://api.deepseek.com/v1/", " deepseek-flash ", "  secret  ");
    expect(store.data.get("endpoint")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(store.data.get("model")).toBe("deepseek-flash");
    expect(credentials.data.get("TransformAgent\u0000https://api.deepseek.com/v1/chat/completions")).toBe(
      "secret",
    );
  });

  it("rejects invalid endpoints and empty model names", () => {
    const { settings } = makeSettings();
    expect(() => settings.save("http://example.com/v1", "model", "")).toThrowError(
      /HTTPS 接口地址/,
    );
    expect(() => settings.save("https://api.deepseek.com", "  ", "")).toThrowError(/模型名称/);
  });

  it("keeps an empty key out of the credential store", () => {
    const { settings, credentials } = makeSettings();
    settings.save("https://api.deepseek.com", "deepseek-flash", "   ");
    expect(credentials.data.size).toBe(0);
  });

  it("reports credential failures to the dialog", () => {
    const credentials = new FakeCredentials();
    credentials.set = () => {
      throw new CredentialError("无法写入 Windows 凭据管理器。");
    };
    const { settings } = makeSettings({}, { credentials });
    expect(() => settings.save("https://api.deepseek.com", "deepseek-flash", "secret")).toThrowError(
      CredentialError,
    );
  });
});

describe("Settings.hotkey", () => {
  it("persists the capture hotkey and reports store failures", () => {
    const { settings, store } = makeSettings();
    expect(settings.hotkey()).toBe("Ctrl+Alt+Shift+Y");
    settings.saveHotkey("Ctrl+Shift+S");
    expect(settings.hotkey()).toBe("Ctrl+Shift+S");

    store.flushFails = true;
    expect(() => settings.saveHotkey("Alt+A+S")).toThrowError(StoreError);
  });
});
