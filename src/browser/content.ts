// Chrome injects this file as a classic script. Keep its declarations inside
// the closure because the toolbar can inject it into the same document again.
(() => {
  const scope = globalThis as typeof globalThis & { transformAgentPageInstalled?: boolean };
  if (scope.transformAgentPageInstalled) return;
  scope.transformAgentPageInstalled = true;

  const BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,[role='paragraph']";
  const MAIN = "main,[role='main'],article";
  const EXCLUDED = [
    "nav", "aside", "footer", "[role='navigation']", "[role='menu']", "[role='dialog']",
    "form", "button", "input", "textarea", "select", "pre", "script", "style", "template",
    "[contenteditable]:not([contenteditable='false'])", "[translate='no']", "[hidden]", "[aria-hidden='true']",
  ].join(",");
  const EXCLUDED_BLOCKS = `${EXCLUDED},a`;
  const MAX_CONCURRENT = 2;
  const MAX_SOURCE_LENGTH = 6000;

  interface Paragraph {
    source: string;
    nearby: boolean;
    pending: number | null;
    output: HTMLSpanElement | null;
  }

  function readSource(element: HTMLElement): string {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node instanceof Element) {
          if (node.matches(EXCLUDED)) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility !== "visible") return NodeFilter.FILTER_REJECT;
          if (node.tagName !== "BR") return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const parts: string[] = [];
    while (walker.nextNode()) {
      parts.push(walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode.nodeValue ?? "" : " ");
    }
    return parts.join("").replace(/\s+/g, " ").trim();
  }

  function needsTranslation(source: string, element: HTMLElement): boolean {
    if (source.length < 2 || source.length > MAX_SOURCE_LENGTH) return false;
    const letters = source.match(/\p{L}/gu);
    if (!letters) return false;
    // For pages without language tags, kana distinguishes Japanese text from
    // Chinese. A Japanese lang tag also covers short kanji-only headings.
    const language = element.closest("[lang]")?.getAttribute("lang") ?? "";
    if (/^ja(?:-|$)/i.test(language) || /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(source)) return true;
    const han = source.match(/\p{Script=Han}/gu)?.length ?? 0;
    return han * 2 <= letters.length;
  }

  class PageTranslation {
    private readonly paragraphs = new Map<HTMLElement, Paragraph>();
    private readonly requests = new Map<number, HTMLElement>();
    private readonly outputs = new WeakSet<Node>();
    private readonly intersection = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const paragraph = this.paragraphs.get(entry.target as HTMLElement);
        if (paragraph) paragraph.nearby = entry.isIntersecting;
      }
      this.translateNearby();
    }, { rootMargin: "240px 0px" });
    private readonly mutations = new MutationObserver((records) => {
      // Appending our own translation must not trigger rescans indefinitely.
      if (records.some((record) => record.removedNodes.length > 0 || record.addedNodes.length === 0 ||
          Array.from(record.addedNodes).some((node) => !this.outputs.has(node)))) this.scheduleScan();
    });
    private timer: number | undefined;
    private port: chrome.runtime.Port | null = null;
    private nextId = 0;

    start(): void {
      this.mutations.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["hidden", "aria-hidden", "contenteditable", "translate", "lang"],
      });
      this.scan();
    }

    stop(): void {
      clearTimeout(this.timer);
      this.mutations.disconnect();
      this.intersection.disconnect();
      const port = this.port;
      this.port = null;
      port?.disconnect();
      for (const paragraph of this.paragraphs.values()) paragraph.output?.remove();
      this.requests.clear();
      this.paragraphs.clear();
    }

    private scheduleScan(): void {
      if (this.timer !== undefined) return;
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.scan();
      }, 120);
    }

    private scan(): void {
      const main = document.querySelector("main,[role='main']");
      const roots = main ? [main] : Array.from(document.querySelectorAll("article"));
      if (!roots.length) roots.push(document.body);
      const found = new Set<HTMLElement>();
      for (const root of roots) {
        for (const element of root.querySelectorAll<HTMLElement>(BLOCKS)) {
          if (found.has(element) || element.closest(EXCLUDED_BLOCKS) || element.querySelector(BLOCKS)) continue;
          const header = element.closest("header");
          if (header && !header.closest(MAIN)) continue;

          const source = readSource(element);
          if (!needsTranslation(source, element)) continue;
          found.add(element);
          const previous = this.paragraphs.get(element);
          if (previous?.source === source) {
            if (previous.output && previous.output.parentNode !== element) element.append(previous.output);
            continue;
          }

          // Recycled SPA nodes can still have a request for their old text.
          if (previous) this.remove(element, previous);
          this.paragraphs.set(element, { source, nearby: false, pending: null, output: null });
          this.intersection.observe(element);
        }
      }

      for (const [element, paragraph] of this.paragraphs) {
        if (!found.has(element)) this.remove(element, paragraph);
      }
      this.translateNearby();
    }

    private remove(element: HTMLElement, paragraph: Paragraph): void {
      this.intersection.unobserve(element);
      paragraph.output?.remove();
      if (paragraph.pending !== null) {
        this.requests.delete(paragraph.pending);
        this.send({ type: "cancel", id: paragraph.pending });
      }
      this.paragraphs.delete(element);
    }

    private send(message: PageTranslationJob): boolean {
      try {
        if (!this.port) {
          if (message.type === "cancel") return false;
          const port = chrome.runtime.connect({ name: "page-translation" });
          this.port = port;
          port.onMessage.addListener((result: PageTranslationResult) => this.receive(result));
          port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (this.port !== port) return;
            this.port = null;
            for (const id of Array.from(this.requests.keys())) {
              this.receive({ id, error: "翻译连接已断开。" }, false);
            }
          });
        }
        this.port.postMessage(message);
        return true;
      } catch {
        return false;
      }
    }

    private translateNearby(): void {
      for (const [element, paragraph] of this.paragraphs) {
        if (this.requests.size >= MAX_CONCURRENT) return;
        if (!paragraph.nearby || paragraph.pending !== null || paragraph.output ||
            !element.isConnected || !element.getClientRects().length || getComputedStyle(element).visibility !== "visible") continue;
        if (readSource(element) !== paragraph.source) {
          this.scheduleScan();
          continue;
        }

        const id = this.nextId++;
        paragraph.pending = id;
        this.requests.set(id, element);
        if (!this.send({ type: "translate", id, text: paragraph.source })) {
          this.receive({ id, error: "无法连接扩展服务。" }, false);
        }
      }
    }

    private receive(result: PageTranslationResult, continueQueue = true): void {
      const element = this.requests.get(result.id);
      if (!element) return;
      this.requests.delete(result.id);
      const paragraph = this.paragraphs.get(element);
      if (paragraph?.pending !== result.id) return;
      paragraph.pending = null;
      if (element.isConnected && readSource(element) === paragraph.source) {
        this.showResult(element, paragraph, result);
      } else {
        this.scheduleScan();
      }
      if (continueQueue) this.translateNearby();
    }

    private showResult(element: HTMLElement, paragraph: Paragraph, result: PageTranslationResult): void {
      const output = document.createElement("span");
      output.dataset.transformagentTranslation = "";
      output.lang = "zh-CN";
      output.dir = "ltr";
      output.translate = false;
      Object.assign(output.style, {
        display: "block", marginBlockStart: "0.4em", paddingInlineStart: "0.6em",
        borderInlineStart: "2px solid currentColor", fontSize: "0.94em", whiteSpace: "pre-wrap",
      });
      if ("translation" in result) {
        // The response is model output. Inserting it as text preserves markup
        // in the original and keeps generated HTML inert.
        output.textContent = result.translation;
      } else {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "翻译失败 · 重试";
        retry.title = result.error;
        retry.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          output.remove();
          paragraph.output = null;
          this.translateNearby();
        });
        output.append(retry);
      }
      this.outputs.add(output);
      paragraph.output = output;
      element.append(output);
    }
  }

  let page: PageTranslation | null = null;
  chrome.runtime.onMessage.addListener((command: PageTranslationCommand, sender, respond) => {
    if (sender.id !== chrome.runtime.id || command.type !== "toggle-page") return;
    let status: PageTranslationStatus;
    if (page) {
      page.stop();
      page = null;
      status = "off";
    } else if (!command.hasKey) {
      status = "needs-key";
    } else {
      page = new PageTranslation();
      page.start();
      status = "on";
    }
    respond(status);
  });
  addEventListener("pagehide", () => {
    page?.stop();
    page = null;
  });
})();
