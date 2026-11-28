/** Settings dialog: endpoint, model and API key (kept in Credential Manager). */

const form = document.getElementById("form") as HTMLFormElement;
const address = document.getElementById("address") as HTMLInputElement;
const model = document.getElementById("model") as HTMLInputElement;
const key = document.getElementById("key") as HTMLInputElement;
const cancel = document.getElementById("cancel") as HTMLButtonElement;

window.bridge.on("settings:values", (payload: { endpoint: string; model: string }) => {
  address.value = payload.endpoint;
  model.value = payload.model;
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = (await window.bridge.invoke("settings:save", {
    address: address.value,
    model: model.value,
    key: key.value,
  })) as { close: boolean };
  if (result.close) {
    window.close();
  }
});

cancel.addEventListener("click", () => window.close());

export {};
