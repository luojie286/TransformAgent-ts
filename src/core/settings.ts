/**
 * Model settings and credential resolution.
 *
 * Ported from the Python reference (`transformagent/settings.py`). Settings
 * storage, the Windows credential store and the user-scoped environment are
 * injected so this logic stays testable without Windows APIs.
 */

import { DEFAULT_HOTKEY } from "./hotkey.js";
import {
  BAILIAN_ENDPOINT,
  DEEPSEEK_ENDPOINT,
  DEEPSEEK_ENDPOINTS,
  DEFAULT_MODEL,
  type TranslationConfig,
} from "./translation.js";

/** The user edited a value that cannot be accepted (Python's ValueError). */
export class InvalidSettingError extends Error {}

/** The credential store refused an operation (Python's KeyringError). */
export class CredentialError extends Error {}

/** The settings store could not persist (Python's OSError). */
export class StoreError extends Error {}

export interface SettingsStore {
  read(key: string, defaultValue: string): string;
  write(key: string, value: string): void;
  /** Persist pending writes. Returns false when the write failed (QSettings.status). */
  flush(): boolean;
}

export interface CredentialStore {
  get(service: string, account: string): string | null;
  set(service: string, account: string, password: string): void;
}

export interface Environment {
  /** Process environment lookup (os.getenv). */
  get(name: string): string | undefined;
  /**
   * User-scoped variable as Windows persists it (HKCU\Environment). An
   * already open launcher may have inherited its environment before the user
   * set the variable.
   */
  userGet(name: string): string;
}

export interface SettingsDeps {
  store: SettingsStore;
  credentials: CredentialStore;
  env: Environment;
}

export function environmentKey(name: string, env: Environment): string {
  const key = (env.get(name) ?? "").trim();
  if (key) return key;
  return env.userGet(name).trim();
}

export function endpointUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidSettingError("请输入 HTTPS 接口地址，或本机测试地址。");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (
    !hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
  ) {
    throw new InvalidSettingError("请输入 HTTPS 接口地址，或本机测试地址。");
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : trimmed + "/chat/completions";
}

export class Settings {
  private readonly store: SettingsStore;
  private readonly credentials: CredentialStore;
  private readonly env: Environment;

  constructor(deps: SettingsDeps) {
    this.store = deps.store;
    this.credentials = deps.credentials;
    this.env = deps.env;
  }

  endpoint(): string {
    return this.store.read("endpoint", DEEPSEEK_ENDPOINT);
  }

  model(): string {
    return this.store.read("model", DEFAULT_MODEL);
  }

  hotkey(): string {
    return this.store.read("capture_hotkey", DEFAULT_HOTKEY);
  }

  saveHotkey(hotkey: string): void {
    this.store.write("capture_hotkey", hotkey);
    if (!this.store.flush()) {
      throw new StoreError("本次运行已启用新快捷键，但无法保存到设置。");
    }
  }

  config(): TranslationConfig {
    const override = this.env.get("TRANSFORMAGENT_API_URL") ?? "";
    const endpoint = endpointUrl(override || this.endpoint());
    const model = this.env.get("TRANSFORMAGENT_MODEL") || this.model();
    let key = override ? (this.env.get("TRANSFORMAGENT_API_KEY") ?? "") : "";
    // Provider credentials are scoped to their first-party endpoints.
    if (!key && DEEPSEEK_ENDPOINTS.has(endpoint)) {
      key = environmentKey("DEEPSEEK_API_KEY", this.env);
    }
    if (!key && endpoint === BAILIAN_ENDPOINT) {
      key = environmentKey("QWEN_API_KEY", this.env);
    }
    if (!key && !override) {
      key = this.credentials.get("TransformAgent", endpoint) ?? "";
    }
    return { endpoint, model, key: key.trim() };
  }

  save(address: string, model: string, key: string): void {
    const endpoint = endpointUrl(address);
    const modelName = model.trim();
    if (!modelName) {
      throw new InvalidSettingError("请输入模型名称。");
    }
    if (key.trim()) {
      this.credentials.set("TransformAgent", endpoint, key.trim());
    }
    this.store.write("endpoint", endpoint);
    this.store.write("model", modelName);
    this.store.flush();
  }
}
