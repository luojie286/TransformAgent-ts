// Desktop smoke for the capture-hotkey dialog, mirroring the desktop tests of
// the Python reference: it drives the real Workflow, clicks "保存" like a user
// and asserts every branch (single combination, chord, invalid input,
// unchanged hotkey). Requires an unlocked interactive Windows desktop.
// The app's userData is redirected to a temp directory first, so the smoke
// never touches the user's real settings.
//
// Usage: npm run test:desktop

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, dialog } from "electron";
import { Workflow } from "../../out/main/workflow.js";

const warnings = [];
let currentCase = "";
const realMessageBox = dialog.showMessageBox.bind(dialog);
dialog.showMessageBox = async (...args) => {
  const options = args.length > 1 ? args[1] : args[0];
  warnings.push({ case: currentCase, title: options.title, message: options.message });
  return realMessageBox(...args);
};

const CASES = [
  { name: "single-combination", input: "Ctrl+Shift+S", closes: true },
  { name: "chord", input: "Alt+A+S", closes: true },
  { name: "invalid-input", input: "Alt", closes: false, warning: "快捷键未更改" },
  { name: "unchanged-hotkey", input: "Alt+A+S", closes: true },
];

function fail(message) {
  console.error("FAIL:", message);
  app.exit(1);
}

async function main() {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "transformagent-desktop-")));
  await app.whenReady();
  app.on("window-all-closed", () => {});
  const workflow = new Workflow();

  for (const testCase of CASES) {
    currentCase = testCase.name;
    const dialogWindow = await workflow.openHotkeySettings();
    if (dialogWindow.isDestroyed()) fail(`${testCase.name}: 对话框没有打开`);

    await dialogWindow.webContents.executeJavaScript(`
      (function () {
        const input = document.getElementById("hotkey");
        input.value = ${JSON.stringify(testCase.input)};
        document.getElementById("form").requestSubmit();
        return "clicked";
      })()
    `);
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const alive = !dialogWindow.isDestroyed();
    if (alive === testCase.closes) {
      fail(`${testCase.name}: 期望对话框${testCase.closes ? "关闭" : "保留"}, 实际${alive ? "保留" : "关闭"}`);
    }
    if (testCase.warning && !warnings.some((w) => w.case === testCase.name && w.title === testCase.warning)) {
      fail(`${testCase.name}: 期望警告 ${testCase.warning}, 实际 ${JSON.stringify(warnings)}`);
    }
    if (!testCase.warning && warnings.some((w) => w.case === testCase.name)) {
      fail(`${testCase.name}: 不应有警告, 实际 ${JSON.stringify(warnings)}`);
    }
    if (!dialogWindow.isDestroyed()) dialogWindow.destroy();
    console.log(`PASS: ${testCase.name}`);
  }

  workflow.close();
  console.log("hotkey dialog desktop smoke passed");
  app.exit(0);
}

void main().catch((error) => {
  fail(String(error));
});
