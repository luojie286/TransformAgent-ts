function selectFixture(page, kind, { mode = "closed", text = "" } = {}) {
  return page.evaluate(({ kind, mode, text }) => {
    document.activeElement?.blur();
    const wrapper = document.createElement("div");
    const input = document.createElement("input");
    input.type = "text";
    input.value = "Synthetic editor content";
    const caption = document.createElement("span");
    caption.textContent = text;
    let selected = wrapper;
    if (kind === "native-controls") {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      input.hidden = true;
      const textarea = document.createElement("textarea");
      textarea.textContent = "Synthetic textarea content";
      textarea.hidden = true;
      const hiddenInput = document.createElement("input");
      hiddenInput.type = "text";
      hiddenInput.value = "Synthetic hidden input content";
      hiddenInput.style.visibility = "hidden";
      wrapper.append(checkbox, input, caption, textarea, hiddenInput);
    } else if (kind === "visible-input") {
      wrapper.append("Text before the input. ", input, " Text after the input.");
    } else {
      const host = document.createElement("span");
      const root = host.attachShadow({ mode });
      root.append(input, caption);
      if (kind === "read-only") {
        wrapper.append(host);
        selected = caption;
      } else if (kind === "within-editor") {
        wrapper.append(host);
        selected = root;
      } else {
        wrapper.append("Text before the widget. ", host, " Text after the widget.");
      }
    }
    document.body.append(wrapper);
    const range = new Range();
    range.selectNodeContents(selected);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, { kind, mode, text });
}

export const selectReadOnlyWidget = (page, mode, text) => selectFixture(page, "read-only", { mode, text });
export const selectAcrossWidgetEditor = (page) => selectFixture(page, "across-editor");
export const selectBesideNativeControls = (page, text) => selectFixture(page, "native-controls", { text });
export const selectWithinWidgetEditor = (page) => selectFixture(page, "within-editor", { text: "Synthetic read-only content" });
export const selectAcrossVisibleInput = (page) => selectFixture(page, "visible-input");

export function focusTransparentInput(page) {
  return page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "text";
    input.value = "Synthetic transparent input content";
    input.style.opacity = "0";
    document.body.append(input);
    input.focus();
    return document.activeElement === input;
  });
}
