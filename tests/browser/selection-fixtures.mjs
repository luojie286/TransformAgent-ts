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
      wrapper.append(checkbox, input, caption);
    } else {
      const host = document.createElement("span");
      const root = host.attachShadow({ mode });
      root.append(input, caption);
      if (kind === "read-only") {
        wrapper.append(host);
        selected = caption;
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
