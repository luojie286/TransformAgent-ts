import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const HOST = "[data-transformagent-selection]";

export function selectionPanel(page, worker, tabId) {
  // Read the closed UI in the privileged extension world. Click it through
  // the browser so the production trusted-event check is still exercised.
  const read = () => worker.evaluate(async ({ tabId, selector }) => {
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [selector],
      func: (selector) => {
        const host = document.querySelector(selector);
        if (!host) return null;
        const root = chrome.dom.openOrClosedShadowRoot(host);
        if (!root) return null;
        const bounds = (button) => button?.getClientRects().length ? button.getBoundingClientRect().toJSON() : null;
        const status = root.querySelector("p[role=status]");
        return {
          title: root.querySelector("h2")?.textContent,
          original: root.querySelector(".original")?.textContent ?? "",
          text: status?.textContent,
          lang: status?.lang,
          hasHtml: Boolean(status?.childElementCount),
          retry: bounds(root.querySelector(".retry")),
          close: bounds(root.querySelector("header button")),
        };
      },
    });
    return execution.result;
  }, { tabId, selector: HOST });

  return {
    async waitForText(expected) {
      const deadline = Date.now() + 12_000;
      do {
        const state = await read();
        if (state?.text === expected) return state;
        await sleep(25);
      } while (Date.now() < deadline);
      assert.fail(`Timed out waiting for selection status: ${expected}`);
    },
    async click(which) {
      const box = (await read())?.[which];
      assert.ok(box, `Missing ${which} button`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    },
    waitForClosed() {
      return page.locator(HOST).waitFor({ state: "detached", timeout: 12_000 });
    },
  };
}
