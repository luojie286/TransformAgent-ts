import { describe, expect, it } from "vitest";
import { Shortcut } from "../src/core/hotkey.js";
import {
  CredentialError,
  InvalidSettingError,
  Settings,
  StoreError,
} from "../src/core/settings.js";
import {
  applyHotkeySave,
  applySettingsSave,
  type HotkeySaveDeps,
} from "../src/ui/dialog-actions.js";

function hotkeyDeps(overrides: Partial<HotkeySaveDeps> = {}) {
  const calls: string[] = [];
  const deps: HotkeySaveDeps = {
    parse: (text) => {
      calls.push(`parse:${text}`);
      return Shortcut.parse(text);
    },
    register: (shortcut) => {
      calls.push(`register:${shortcut}`);
      return true;
    },
    updateLabel: () => {
      calls.push("updateLabel");
    },
    save: (text) => {
      calls.push(`save:${text}`);
    },
    ...overrides,
  };
  return { deps, calls };
}

describe("applyHotkeySave", () => {
  it("saves a valid combination canonically and closes", () => {
    const { deps, calls } = hotkeyDeps();
    const outcome = applyHotkeySave(deps, "s+alt");
    expect(outcome).toEqual({ close: true });
    expect(calls).toEqual(["parse:s+alt", "register:Alt+S", "updateLabel", "save:Alt+S"]);
  });

  it("keeps the dialog open and explains invalid input", () => {
    const { deps, calls } = hotkeyDeps();
    const outcome = applyHotkeySave(deps, "Alt");
    expect(outcome.close).toBe(false);
    expect(outcome.warning?.title).toBe("快捷键未更改");
    expect(outcome.warning?.message).toContain("修饰键和普通键");
    expect(calls).toEqual(["parse:Alt"]);
  });

  it("keeps the dialog open when Windows refuses the combination", () => {
    const { deps } = hotkeyDeps({ register: () => false });
    const outcome = applyHotkeySave(deps, "Ctrl+Shift+S");
    expect(outcome.close).toBe(false);
    expect(outcome.warning).toEqual({
      title: "快捷键未更改",
      message: "无法启用这个组合键，可能已被占用。",
    });
  });

  it("surfaces a throwing register instead of a dead click", () => {
    // Regression: a koffi callback error escaped the invoke handler and the
    // dialog reacted to "保存" with nothing at all.
    const { deps } = hotkeyDeps({
      register: () => {
        throw new Error("Unexpected HOOKPROC type, expected <callback> * type");
      },
    });
    const outcome = applyHotkeySave(deps, "Alt+A+S");
    expect(outcome.close).toBe(false);
    expect(outcome.warning?.title).toBe("快捷键未更改");
    expect(outcome.warning?.message).toContain("HOOKPROC");
  });

  it("closes after warning when persisting the hotkey fails", () => {
    const { deps, calls } = hotkeyDeps({
      save: () => {
        throw new StoreError("本次运行已启用新快捷键，但无法保存到设置。");
      },
    });
    const outcome = applyHotkeySave(deps, "Ctrl+Shift+S");
    expect(outcome.close).toBe(true);
    expect(outcome.warning).toEqual({
      title: "快捷键保存失败",
      message: "本次运行已启用新快捷键，但无法保存到设置。",
    });
    expect(calls).toContain("updateLabel");
  });
});

describe("applySettingsSave", () => {
  it("closes and reports back on success", () => {
    let saved: unknown = null;
    let notified = 0;
    const outcome = applySettingsSave(
      {
        save: (values) => {
          saved = values;
        },
        onSaved: () => {
          notified += 1;
        },
      },
      { address: "https://api.deepseek.com", model: "deepseek-flash", key: "secret" },
    );
    expect(outcome).toEqual({ close: true });
    expect(saved).toEqual({
      address: "https://api.deepseek.com",
      model: "deepseek-flash",
      key: "secret",
    });
    expect(notified).toBe(1);
  });

  it("keeps the dialog open on validation and credential errors", () => {
    for (const error of [
      new InvalidSettingError("请输入 HTTPS 接口地址，或本机测试地址。"),
      new InvalidSettingError("请输入模型名称。"),
      new CredentialError("无法写入 Windows 凭据管理器。"),
    ]) {
      const outcome = applySettingsSave(
        {
          save: () => {
            throw error;
          },
        },
        { address: "http://example.com", model: "m", key: "k" },
      );
      expect(outcome.close).toBe(false);
      expect(outcome.warning?.title).toBe("设置未保存");
      expect(outcome.warning?.message).toBe(error.message);
    }
  });

  it("reports the real Settings.save errors like the Python dialog", () => {
    const values = new Map<string, string>();
    const settings = new Settings({
      store: {
        read: (key, fallback) => values.get(key) ?? fallback,
        write: (key, value) => values.set(key, value),
        flush: () => true,
      },
      credentials: {
        get: () => null,
        set: () => {
          throw new CredentialError("无法写入 Windows 凭据管理器。");
        },
      },
      env: { get: () => undefined, userGet: () => "" },
    });

    for (const [input, pattern] of [
      [{ address: "http://example.com", model: "m", key: "" }, /HTTPS 接口地址/],
      [{ address: "https://api.deepseek.com", model: " ", key: "" }, /模型名称/],
      [{ address: "https://api.deepseek.com", model: "m", key: "secret" }, /凭据管理器/],
    ] as Array<[{ address: string; model: string; key: string }, RegExp]>) {
      const outcome = applySettingsSave(
        { save: (v) => settings.save(v.address, v.model, v.key) },
        input,
      );
      expect(outcome.close).toBe(false);
      expect(outcome.warning?.title).toBe("设置未保存");
      expect(outcome.warning?.message).toMatch(pattern);
    }
  });
});
