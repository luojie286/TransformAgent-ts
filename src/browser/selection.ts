(() => {
  if (globalThis.transformAgentSelection) return;

  const EDITABLE = "form,input,textarea,select,[contenteditable]:not([contenteditable='false'])";
  const EDITABLE_MESSAGE = "输入框中的文字不能用划词翻译。";
  const GAP = 8;

  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host {
      all: initial;
      position: fixed;
      z-index: 2147483647;
      width: min(384px, calc(100vw - 16px));
      color-scheme: light dark;
    }
    section {
      box-sizing: border-box;
      max-height: min(420px, calc(100vh - 16px));
      overflow: auto;
      border: 1px solid color-mix(in srgb, CanvasText 28%, Canvas);
      border-radius: 10px;
      padding: 12px;
      box-shadow: 0 5px 18px #0003;
      background: Canvas;
      color: CanvasText;
      font: 14px/1.5 system-ui, sans-serif;
      overflow-wrap: anywhere;
    }
    header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    h2 { margin: 0; font-size: 15px; }
    p { margin: 8px 0 0; white-space: pre-wrap; }
    .original { padding-bottom: 8px; border-bottom: 1px solid color-mix(in srgb, CanvasText 20%, Canvas); }
    button { color: ButtonText; background: ButtonFace; border: 1px solid ButtonBorder; border-radius: 5px; padding: 3px 8px; font: inherit; cursor: pointer; }
    .retry { margin-top: 8px; }
  `);

  interface Snapshot {
    text: string;
    anchor: () => DOMRect;
    problem?: string;
  }

  function readSelection(maxLength: number): Snapshot | null {
    const field = document.activeElement;
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
        field.selectionStart !== null && field.selectionStart !== field.selectionEnd) {
      return { text: "", anchor: () => field.getBoundingClientRect(), problem: EDITABLE_MESSAGE };
    }

    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || selected.rangeCount === 0) return null;
    const range = selected.getRangeAt(0).cloneRange();
    const anchor = () => {
      const rects = range.getClientRects();
      return rects[rects.length - 1] ?? range.getBoundingClientRect();
    };
    const ancestor = range.commonAncestorContainer;
    const container = ancestor instanceof Element ? ancestor : ancestor.parentElement;
    if (container?.closest(EDITABLE) ||
        Array.from(container?.querySelectorAll(EDITABLE) ?? []).some((node) => range.intersectsNode(node))) {
      return { text: "", anchor, problem: EDITABLE_MESSAGE };
    }

    const text = selected.toString().trim();
    if (!text || range.getClientRects().length === 0) {
      return { text: "", anchor, problem: "选区没有可翻译的文字。" };
    }
    if (text.length > maxLength) {
      return { text: "", anchor, problem: `选区超过 ${maxLength} 字符，请分段选择。` };
    }
    return { text, anchor };
  }

  let panel: SelectionPanel | null = null;

  function closePanel(): boolean {
    if (!panel) return false;
    const previous = panel;
    panel = null;
    previous.dispose();
    return true;
  }

  class SelectionPanel {
    private readonly host = document.createElement("div");
    private readonly output = document.createElement("p");
    private readonly retry = document.createElement("button");
    private readonly previousFocus = document.activeElement;
    private port: chrome.runtime.Port | null = null;

    constructor(
      private readonly snapshot: Snapshot,
      private readonly targetLanguage: BrowserTranslationTarget,
    ) {
      this.host.dataset.transformagentSelection = "";
      this.host.translate = false;
      const shadow = this.host.attachShadow({ mode: "open" });
      shadow.adoptedStyleSheets = [style];
      const dialog = document.createElement("section");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-labelledby", "selection-title");

      const header = document.createElement("header");
      const title = document.createElement("h2");
      title.id = "selection-title";
      title.textContent = "划词翻译";
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "关闭";
      close.addEventListener("click", closePanel);
      header.append(title, close);
      dialog.append(header);
      if (snapshot.text) {
        const original = document.createElement("p");
        original.className = "original";
        original.textContent = snapshot.text;
        dialog.append(original);
      }

      this.output.setAttribute("role", "status");
      this.output.lang = "zh-CN";
      this.output.dir = "ltr";
      this.retry.type = "button";
      this.retry.className = "retry";
      this.retry.textContent = "重试";
      this.retry.hidden = true;
      this.retry.addEventListener("click", () => {
        close.focus({ preventScroll: true });
        this.translate();
      });
      dialog.append(this.output, this.retry);
      shadow.append(dialog);
      document.documentElement.append(this.host);
      document.addEventListener("pointerdown", this.onPointerDown, true);
      document.addEventListener("keydown", this.onKeyDown, true);
      window.addEventListener("resize", this.place);
      window.addEventListener("scroll", this.place, true);

      if (snapshot.problem) this.show(snapshot.problem);
      else this.translate();
      close.focus({ preventScroll: true });
    }

    dispose(): void {
      this.disconnect();
      document.removeEventListener("pointerdown", this.onPointerDown, true);
      document.removeEventListener("keydown", this.onKeyDown, true);
      window.removeEventListener("resize", this.place);
      window.removeEventListener("scroll", this.place, true);
      const restoreFocus = document.activeElement === this.host;
      this.host.remove();
      if (restoreFocus && this.previousFocus instanceof HTMLElement && this.previousFocus.isConnected) {
        this.previousFocus.focus({ preventScroll: true });
      }
    }

    private readonly onPointerDown = (event: PointerEvent): void => {
      if (!event.composedPath().includes(this.host)) closePanel();
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    };

    private readonly place = (): void => {
      const anchor = this.snapshot.anchor();
      const width = this.host.offsetWidth;
      const height = this.host.offsetHeight;
      const maxLeft = Math.max(GAP, window.innerWidth - width - GAP);
      const maxTop = Math.max(GAP, window.innerHeight - height - GAP);
      const below = anchor.bottom + GAP;
      const top = below <= maxTop ? below : anchor.top - height - GAP;
      this.host.style.left = `${Math.min(maxLeft, Math.max(GAP, anchor.left))}px`;
      this.host.style.top = `${Math.min(maxTop, Math.max(GAP, top))}px`;
    };

    private show(text: string, canRetry = false, language: BrowserTranslationTarget = "zh-CN"): void {
      this.output.lang = language;
      this.output.textContent = text;
      this.retry.hidden = !canRetry;
      this.place();
    }

    private disconnect(): void {
      const port = this.port;
      this.port = null;
      port?.disconnect();
    }

    private translate(): void {
      this.show("正在翻译……");
      try {
        const port = chrome.runtime.connect({ name: "page-translation" });
        this.port = port;
        port.onMessage.addListener((result: PageTranslationResult) => {
          if (this.port !== port || result.id !== 0) return;
          this.disconnect();
          if ("translation" in result) this.show(result.translation, false, this.targetLanguage);
          else this.show(result.error, true);
        });
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (this.port !== port) return;
          this.port = null;
          this.show("翻译连接已断开。", true);
        });
        const job: PageTranslationJob = {
          type: "translate", id: 0, text: this.snapshot.text, targetLanguage: this.targetLanguage,
        };
        port.postMessage(job);
      } catch {
        this.disconnect();
        this.show("无法连接扩展服务。", true);
      }
    }
  }

  globalThis.transformAgentSelection = {
    open(maxLength, targetLanguage) {
      const snapshot = readSelection(maxLength);
      if (!snapshot) return false;
      panel = new SelectionPanel(snapshot, targetLanguage);
      return true;
    },
    close: closePanel,
  };
})();
