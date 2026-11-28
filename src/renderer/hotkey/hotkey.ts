/** Capture hotkey dialog. Invalid candidates keep this dialog open. */

const form = document.getElementById("form") as HTMLFormElement;
const hotkey = document.getElementById("hotkey") as HTMLInputElement;
const cancel = document.getElementById("cancel") as HTMLButtonElement;

window.bridge.on("hotkey:value", (payload: { text: string }) => {
  hotkey.value = payload.text;
  hotkey.select();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = (await window.bridge.invoke("hotkey:save", { text: hotkey.value })) as {
    close: boolean;
  };
  if (result.close) {
    window.close();
  }
});

cancel.addEventListener("click", () => window.close());

export {};
