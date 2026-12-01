(() => {
  if (globalThis.transformAgentSelection) return;

  const NATIVE_TEXT_CONTROL = "input,textarea,select";
  const EDITABLE_CONTROL = "textarea,select,[role~='textbox'],[role~='searchbox']";
  const NON_TEXT_INPUT_TYPES = new Set([
    "button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit",
  ]);
  const EDITABLE_MESSAGE = "输入框中的文字不能用划词翻译。";
  const GAP = 8;
  const cache = globalThis.transformAgentTranslationCache;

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

  function shadowRootOf(element: Element): ShadowRoot | null {
    return element instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(element) : element.shadowRoot;
  }

  function focusedElement(): Element | null {
    let element = document.activeElement;
    while (element) {
      const inside = shadowRootOf(element)?.activeElement;
      if (!inside) break;
      element = inside;
    }
    return element;
  }

  function isEditable(element: Element): boolean {
    return element.matches(EDITABLE_CONTROL) ||
      (element instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(element.type)) ||
      (element instanceof HTMLElement && element.isContentEditable);
  }

  function insideEditor(element: Element | null): boolean {
    while (element) {
      if (isEditable(element)) return true;
      const tree = element.getRootNode();
      element = element.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
    }
    return false;
  }

  function includesEditor(range: Range): boolean {
    const ancestor = range.commonAncestorContainer;
    const root = ancestor instanceof ShadowRoot ? ancestor.host :
      ancestor instanceof Element ? ancestor : ancestor.parentElement ?? document.documentElement;
    if (insideEditor(root)) return true;

    // Composed ranges use the host as a boundary for components. Once a host
    // intersects the selection, inspect its shadow tree for editable controls.
    const initial = ancestor instanceof ShadowRoot ? Array.from(ancestor.children) : [root];
    const pending = initial.map((element) => ({ element, checkIntersection: true }));
    while (pending.length) {
      const { element, checkIntersection } = pending.pop()!;
      if (checkIntersection && !range.intersectsNode(element)) continue;
      // A hidden native field contributes no visible selection text. Custom
      // editors can have displayed children even when their own box is absent.
      if (isEditable(element) && (!element.matches(NATIVE_TEXT_CONTROL) ||
          element.checkVisibility({ visibilityProperty: true }))) return true;
      for (const child of element.children) pending.push({ element: child, checkIntersection });
      const shadow = shadowRootOf(element);
      if (shadow) {
        for (const child of shadow.children) pending.push({ element: child, checkIntersection: false });
      }
    }
    return false;
  }

  function narrowShadowRange(selection: Selection, boundary: StaticRange): StaticRange {
    const shadowRoots = new Set<ShadowRoot>();
    let current = boundary;
    // Chromium can rescope a selection made inside a shadow tree to its host.
    // Refine a single-host selection until its precise endpoints are in view.
    while (current.startContainer === current.endContainer && current.endOffset === current.startOffset + 1) {
      const host = current.startContainer.childNodes[current.startOffset];
      const shadow = host instanceof Element ? shadowRootOf(host) : null;
      if (!shadow || shadowRoots.has(shadow)) break;
      shadowRoots.add(shadow);
      const [refined] = selection.getComposedRanges({ shadowRoots: Array.from(shadowRoots) });
      // Keep the broader range if the precise endpoints span different roots.
      if (!refined || refined.startContainer.getRootNode() !== refined.endContainer.getRootNode()) break;
      current = refined;
    }
    return current;
  }

  function readSelection(maxLength: number): Snapshot | null {
    const focused = focusedElement();
    const focusAnchor = () => (focused ?? document.documentElement).getBoundingClientRect();
    if (document.designMode === "on" || insideEditor(focused)) {
      return { text: "", anchor: focusAnchor, problem: EDITABLE_MESSAGE };
    }
    if (focused?.matches("iframe,frame")) {
      return { text: "", anchor: focusAnchor, problem: "请在网页主文档中选择文字。" };
    }

    const selected = window.getSelection();
    if (!selected) return null;
    const boundaries = selected.getComposedRanges();
    if (boundaries.length === 0) return null;
    if (selected.rangeCount > 1 || boundaries.length !== 1) {
      return { text: "", anchor: focusAnchor, problem: "请一次选择一段文字。" };
    }
    const boundary = narrowShadowRange(selected, boundaries[0]);
    const text = selected.toString().trim();
    if (boundary.collapsed || !text) return null;
    const range = document.createRange();
    range.setStart(boundary.startContainer, boundary.startOffset);
    range.setEnd(boundary.endContainer, boundary.endOffset);
    const anchor = () => {
      const rects = range.getClientRects();
      return rects[rects.length - 1] ?? range.getBoundingClientRect();
    };
    if (text.length > maxLength) {
      return { text: "", anchor, problem: `选区超过 ${maxLength} 字符，请分段选择。` };
    }
    if (includesEditor(range)) return { text: "", anchor, problem: EDITABLE_MESSAGE };
    if (range.collapsed || range.getClientRects().length === 0) {
      return { text: "", anchor, problem: "无法定位选区，请重新选择文字。" };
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
    private readonly cacheKey: string;
    private port: chrome.runtime.Port | null = null;

    constructor(
      private readonly snapshot: Snapshot,
      private readonly targetLanguage: BrowserTranslationTarget,
    ) {
      this.cacheKey = cache.key(targetLanguage, snapshot.text);
      this.host.dataset.transformagentSelection = "";
      this.host.translate = false;
      const shadow = this.host.attachShadow({ mode: "closed" });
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
      this.retry.addEventListener("click", (event) => {
        if (!event.isTrusted || this.retry.hidden || this.port) return;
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
      this.disconnect();
      const cached = cache.get(this.cacheKey);
      if (cached !== undefined) {
        this.show(cached, false, this.targetLanguage);
        return;
      }
      this.show("正在翻译……");
      try {
        const port = chrome.runtime.connect({ name: "page-translation" });
        this.port = port;
        port.onMessage.addListener((result: PageTranslationResult) => {
          if (this.port !== port || result.id !== 0) return;
          this.disconnect();
          if ("translation" in result) {
            cache.set(this.cacheKey, result.translation);
            this.show(result.translation, false, this.targetLanguage);
          } else if ("error" in result) {
            this.show(result.error, true);
          } else {
            this.show("所选文字已是目标语种。");
          }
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
      closePanel();
      panel = new SelectionPanel(snapshot, targetLanguage);
      return true;
    },
    close: closePanel,
  };
})();
