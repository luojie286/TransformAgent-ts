/** Translation floating window: bilingual panes plus status and actions. */

interface StatusPayload {
  text: string;
  retry: boolean;
  configure: boolean;
  copy: "hidden" | "ready" | "busy";
}

const status = document.getElementById("status") as HTMLSpanElement;
const original = document.getElementById("original") as HTMLDivElement;
const translated = document.getElementById("translated") as HTMLDivElement;
const settingsButton = document.getElementById("settings") as HTMLButtonElement;
const retryButton = document.getElementById("retry") as HTMLButtonElement;
const copyTranslationButton = document.getElementById("copy-translation") as HTMLButtonElement;
const copyBilingualButton = document.getElementById("copy-bilingual") as HTMLButtonElement;
const closeButton = document.getElementById("close") as HTMLButtonElement;

window.bridge.on("translation:open", () => {
  original.textContent = "";
  translated.textContent = "";
});

window.bridge.on("translation:original", (text: string) => {
  original.textContent = text;
});

window.bridge.on("translation:delta", (text: string) => {
  translated.textContent += text;
});

window.bridge.on("translation:clear", () => {
  translated.textContent = "";
});

window.bridge.on("translation:status", (payload: StatusPayload) => {
  status.textContent = payload.text;
  retryButton.hidden = !payload.retry;
  settingsButton.hidden = !payload.configure;
  for (const button of [copyTranslationButton, copyBilingualButton]) {
    button.hidden = payload.copy === "hidden";
    button.disabled = payload.copy === "busy";
  }
});

copyTranslationButton.addEventListener("click", () =>
  window.bridge.send("translation:copy", "translation"),
);
copyBilingualButton.addEventListener("click", () =>
  window.bridge.send("translation:copy", "bilingual"),
);
closeButton.addEventListener("click", () => window.bridge.send("translation:close"));
retryButton.addEventListener("click", () => window.bridge.send("translation:retry"));
settingsButton.addEventListener("click", () => window.bridge.send("translation:settings"));

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    window.bridge.send("translation:close");
  }
});

export {};
