// Chrome injects this file as a classic script. Keep its declarations inside
// the closure because the toolbar can inject it into the same document again.
(() => {
  const scope = globalThis as typeof globalThis & { transformAgentPageInstalled?: boolean };
  if (scope.transformAgentPageInstalled) return;
  scope.transformAgentPageInstalled = true;

  const TEXT_BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,[role='paragraph']";
  const TABLE_BLOCKS = "caption,th,td";
  const BLOCKS = `${TEXT_BLOCKS},${TABLE_BLOCKS}`;
  const MAIN_LANDMARK = "main,[role='main']";
  const MAIN = `${MAIN_LANDMARK},article`;
  const EXCLUDED = [
    "nav", "aside", "footer", "[role='navigation']", "[role='menu']", "[role='dialog']",
    "form", "button", "input", "textarea", "select", "pre", "script", "style", "template",
    "[contenteditable]:not([contenteditable='false'])", "[translate='no']", "[hidden]", "[aria-hidden='true']",
    // GitHub renders its repository navigation as a native table too.
    ...(location.hostname === "github.com" ? [
      "#folders-and-files[data-testid='screen-reader-heading']",
      "table[aria-labelledby~='folders-and-files']:not(.markdown-body *)",
    ] : []),
  ].join(",");
  const EXCLUDED_BLOCKS = `${EXCLUDED},a`;
  const MAX_CONCURRENT = 2;
  const LETTER = /\p{L}/u;
  const cache = globalThis.transformAgentTranslationCache;

  interface Paragraph {
    source: string;
    nearby: boolean;
    pending: number | null;
    output: HTMLSpanElement | null;
    sourceLanguage: string;
    skipped: boolean;
  }

  interface ParagraphRequest {
    id: number;
    cacheKey: string;
    elements: Set<HTMLElement>;
  }

  interface ParagraphSource {
    text: string;
    before: Element | null;
  }

  function tableOutputAnchor(element: HTMLElement, before: Element | null, lastSourceNode: Node | null): Element | null {
    if (!before) return null;
    // Keep the cell-owned result at cell level. A wrapper containing the
    // last source text stays in front of its translation.
    while (before.parentElement && before.parentElement !== element) {
      before = before.parentElement;
    }
    return lastSourceNode && before.contains(lastSourceNode) ? before.nextElementSibling : before;
  }

  function readSource(element: HTMLElement): ParagraphSource | null {
    const header = element.closest("header");
    if (!element.matches(BLOCKS) || element.closest(EXCLUDED_BLOCKS) ||
        (header && !header.closest(MAIN))) return null;

    const isListItem = element.localName === "li";
    const isTableBlock = element.matches(TABLE_BLOCKS);
    if (!isListItem && !isTableBlock && element.querySelector(TEXT_BLOCKS)) return null;

    let before: Element | null = null;
    let lastSourceNode: Node | null = null;
    let hasNestedBlock = false;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node instanceof Element) {
          // Sublists and nested tables own their contents. Within a cell,
          // existing paragraph blocks also keep their own translations.
          const separateBlock = node.localName === "table" ||
            (isListItem && node.matches("ul,ol")) || (isTableBlock && node.matches(BLOCKS));
          if (separateBlock) {
            before ??= node;
            return NodeFilter.FILTER_REJECT;
          }
          if (node.matches(EXCLUDED)) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility !== "visible") return NodeFilter.FILTER_REJECT;
          if (isListItem && node.matches(BLOCKS)) {
            hasNestedBlock = true;
            return NodeFilter.FILTER_REJECT;
          }
          if (node.tagName !== "BR") return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const parts: string[] = [];
    while (walker.nextNode() && !hasNestedBlock) {
      const node = walker.currentNode;
      const part = node.nodeType === Node.TEXT_NODE ? node.nodeValue ?? "" : " ";
      // Separate text on either side of a skipped block. The first block
      // after the last source text is the translation's insertion point.
      if ((before || isTableBlock) && part.trim()) {
        lastSourceNode = node;
        if (before) {
          parts.push(" ");
          before = null;
        }
      }
      parts.push(part);
    }
    if (hasNestedBlock) return null;
    return {
      text: parts.join("").replace(/\s+/g, " ").trim(),
      before: isTableBlock ? tableOutputAnchor(element, before, lastSourceNode) : before,
    };
  }

  function placeOutput(element: HTMLElement, output: HTMLSpanElement, before: Element | null): void {
    if (before === output) return; // The result already follows its source wrapper.
    const parent = before?.parentElement ?? element;
    if (output.parentNode !== parent || output.nextSibling !== before) {
      parent.insertBefore(output, before);
    }
  }

  function languageOf(element: HTMLElement): string {
    return (element.closest("[lang]")?.getAttribute("lang") ?? "").trim().slice(0, 64).toLowerCase();
  }

  function visibleLandmark(element: Element): boolean {
    if (element.closest(EXCLUDED) || getComputedStyle(element).visibility !== "visible") return false;
    // Inspect the ancestor styles so a visible display: contents landmark
    // stays eligible and a landmark inside a hidden wrapper is skipped.
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === "none" || style.contentVisibility === "hidden") return false;
    }
    return true;
  }

  function contentRoots(): Element[] {
    // Single-page sites can keep multiple main landmarks mounted.
    const mains = Array.from(document.querySelectorAll(MAIN_LANDMARK)).filter(visibleLandmark);
    if (mains.length) return mains;
    const articles = Array.from(document.querySelectorAll("article")).filter(visibleLandmark);
    if (articles.length) return articles;
    return document.body ? [document.body] : [];
  }

  class PageTranslation {
    private readonly paragraphs = new Map<HTMLElement, Paragraph>();
    private readonly requests = new Map<number, ParagraphRequest>();
    private readonly outputs = new WeakSet<Node>();
    private readonly dirtyBlocks = new Set<HTMLElement>();
    private readonly dirtySubtrees = new Set<Element>();
    private roots: Element[] = [];
    private readonly intersection = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const paragraph = this.paragraphs.get(entry.target as HTMLElement);
        if (paragraph) paragraph.nearby = entry.isIntersecting;
      }
      this.translateNearby();
    }, { rootMargin: "240px 0px" });
    private readonly mutations = new MutationObserver((records) => this.invalidate(records));
    private readonly onResize = () => this.scheduleScan();
    private timer: number | undefined;
    private port: chrome.runtime.Port | null = null;
    private nextId = 0;

    constructor(
      private readonly maxSourceLength: number,
      private readonly targetLanguage: BrowserTranslationTarget,
    ) {}

    start(): void {
      this.mutations.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["hidden", "aria-hidden", "contenteditable", "translate", "lang", "role", "style", "class"],
      });
      window.addEventListener("resize", this.onResize);
      // The page may have changed around navigation. Revalidate retained
      // paragraphs and wait for fresh intersection data before sending jobs.
      for (const element of this.paragraphs.keys()) {
        this.dirtyBlocks.add(element);
        this.intersection.observe(element);
      }
      this.scan();
    }

    suspend(): void {
      window.removeEventListener("resize", this.onResize);
      clearTimeout(this.timer);
      this.timer = undefined;
      this.mutations.disconnect();
      this.intersection.disconnect();
      this.intersection.takeRecords();
      const port = this.port;
      this.port = null;
      port?.disconnect();
      // Keep rendered results and their layout in the cached document, even
      // when those results have aged out of the translation reuse cache.
      for (const paragraph of this.paragraphs.values()) {
        paragraph.pending = null;
        paragraph.nearby = false;
      }
      this.requests.clear();
      this.dirtyBlocks.clear();
      this.dirtySubtrees.clear();
      this.roots = [];
    }

    stop(): void {
      this.suspend();
      for (const paragraph of this.paragraphs.values()) paragraph.output?.remove();
      this.paragraphs.clear();
    }

    private invalidate(records: MutationRecord[]): void {
      for (const { type, target, addedNodes, removedNodes } of records) {
        const added = Array.from(addedNodes).filter((node) => !this.outputs.has(node));
        // Our own output insertions leave the source unchanged.
        if (type === "childList" && added.length === 0 && removedNodes.length === 0) continue;
        const element = target instanceof Element ? target : target.parentElement;
        if (!element) continue;

        // A changed descendant can affect the text or eligibility of its
        // enclosing block, including when an inner paragraph was removed.
        let block = element.closest<HTMLElement>(BLOCKS);
        while (block) {
          this.dirtyBlocks.add(block);
          block = block.parentElement?.closest<HTMLElement>(BLOCKS) ?? null;
        }
        if (type === "attributes") {
          this.dirtySubtrees.add(element);
          // A role change can make a tracked element stop matching BLOCKS.
          if (element instanceof HTMLElement && this.paragraphs.has(element)) this.dirtyBlocks.add(element);
        }
        for (const node of added) {
          if (node instanceof Element) this.dirtySubtrees.add(node);
        }
        this.scheduleScan();
      }
    }

    private scheduleScan(changedBlock?: HTMLElement): void {
      if (changedBlock) this.dirtyBlocks.add(changedBlock);
      if (this.timer !== undefined) return;
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.scan();
      }, 120);
    }

    private scan(): void {
      const roots = contentRoots();
      if (roots.length !== this.roots.length || roots.some((root, index) => root !== this.roots[index])) {
        // Full discovery is needed when the site replaces its main content.
        this.roots = roots;
        for (const root of roots) this.dirtySubtrees.add(root);
      }

      for (const [element, paragraph] of this.paragraphs) {
        if (!this.inScope(element)) this.remove(element, paragraph);
      }
      for (const dirty of this.dirtySubtrees) {
        if (!dirty.isConnected) continue;
        for (const root of this.roots) {
          const subtree = root.contains(dirty) ? dirty : dirty.contains(root) ? root : null;
          if (!subtree) continue;
          if (subtree.matches(BLOCKS)) this.dirtyBlocks.add(subtree as HTMLElement);
          for (const block of subtree.querySelectorAll<HTMLElement>(BLOCKS)) this.dirtyBlocks.add(block);
        }
      }
      this.dirtySubtrees.clear();
      for (const block of this.dirtyBlocks) this.refreshBlock(block);
      this.dirtyBlocks.clear();
      this.translateNearby();
    }

    private inScope(element: Element): boolean {
      return element.isConnected && this.roots.some((root) => root.contains(element));
    }

    private refreshBlock(element: HTMLElement): void {
      if (!this.inScope(element)) return;
      const previous = this.paragraphs.get(element);
      const source = readSource(element);
      if (!source || source.text.length < 2 || source.text.length > this.maxSourceLength || !LETTER.test(source.text)) {
        if (previous) this.remove(element, previous);
        return;
      }

      const sourceLanguage = languageOf(element);
      if (previous?.source === source.text && previous.sourceLanguage === sourceLanguage) {
        if (previous.output) placeOutput(element, previous.output, source.before);
        return;
      }

      // Recycled SPA nodes can still have a request for their old text.
      if (previous) this.remove(element, previous);
      this.paragraphs.set(element, { source: source.text, sourceLanguage, nearby: false, pending: null, output: null, skipped: false });
      this.intersection.observe(element);
    }

    private remove(element: HTMLElement, paragraph: Paragraph): void {
      this.intersection.unobserve(element);
      paragraph.output?.remove();
      const request = paragraph.pending === null ? undefined : this.requests.get(paragraph.pending);
      if (request) {
        request.elements.delete(element);
        // A recycled paragraph cannot cancel work still needed by its peers.
        if (request.elements.size === 0) {
          this.requests.delete(request.id);
          this.send({ type: "cancel", id: request.id });
        }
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
      const prefetch: Array<[HTMLElement, Paragraph]> = [];
      for (const [element, paragraph] of this.paragraphs) {
        if (this.translateParagraph(element, paragraph, false) === "prefetch") {
          prefetch.push([element, paragraph]);
        }
      }
      for (const [element, paragraph] of prefetch) {
        this.translateParagraph(element, paragraph, true);
      }
    }

    private translateParagraph(
      element: HTMLElement,
      paragraph: Paragraph,
      allowPrefetch: boolean,
    ): "prefetch" | void {
      if (!paragraph.nearby || paragraph.pending !== null || paragraph.output || paragraph.skipped) return;
      const cacheKey = cache.key(this.targetLanguage, paragraph.source, paragraph.sourceLanguage);
      const cached = cache.get(cacheKey);
      // There are at most two active requests, so no second index is needed.
      const existing = Array.from(this.requests.values()).find((request) => request.cacheKey === cacheKey);
      if (cached === undefined && !existing) {
        if (this.requests.size >= MAX_CONCURRENT) return;
        // Only new requests compete with the text the reader can see.
        if (!allowPrefetch) {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          if (bottom <= 0 || top >= window.innerHeight || right <= 0 || left >= window.innerWidth) return "prefetch";
        }
      }
      if (!this.inScope(element) || !element.getClientRects().length || getComputedStyle(element).visibility !== "visible") return;
      const source = readSource(element);
      if (source?.text !== paragraph.source || languageOf(element) !== paragraph.sourceLanguage) {
        this.scheduleScan(element);
        return;
      }

      if (cached !== undefined) {
        this.showResult(element, paragraph, { translation: cached }, source.before);
        return;
      }
      if (existing) {
        existing.elements.add(element);
        paragraph.pending = existing.id;
        return;
      }

      const id = this.nextId++;
      paragraph.pending = id;
      this.requests.set(id, { id, cacheKey, elements: new Set([element]) });
      if (!this.send({
        type: "translate", id, text: paragraph.source,
        targetLanguage: this.targetLanguage, sourceLanguage: paragraph.sourceLanguage,
      })) {
        this.receive({ id, error: "无法连接扩展服务。" }, false);
      }
    }

    private receive(result: PageTranslationResult, continueQueue = true): void {
      const request = this.requests.get(result.id);
      if (!request) return;
      this.requests.delete(result.id);
      if ("translation" in result) cache.set(request.cacheKey, result.translation);
      for (const element of request.elements) {
        const paragraph = this.paragraphs.get(element);
        if (paragraph?.pending !== result.id) continue;
        paragraph.pending = null;
        const source = this.inScope(element) ? readSource(element) : null;
        if (source?.text === paragraph.source && languageOf(element) === paragraph.sourceLanguage) {
          if ("skipped" in result) paragraph.skipped = true;
          else this.showResult(element, paragraph, result, source.before);
        } else {
          this.scheduleScan(element);
        }
      }
      if (continueQueue) this.translateNearby();
    }

    private showResult(element: HTMLElement, paragraph: Paragraph, result: PageTranslationOutcome, before: Element | null): void {
      const output = document.createElement("span");
      output.dataset.transformagentTranslation = "";
      output.lang = this.targetLanguage;
      output.dir = "ltr";
      output.translate = false;
      Object.assign(output.style, {
        display: "block", marginBlockStart: "0.4em", paddingInlineStart: "0.6em",
        borderInlineStart: "2px solid currentColor", fontSize: "0.94em", whiteSpace: "pre-wrap",
      });
      if (element.closest(TABLE_BLOCKS)) output.style.overflowWrap = "anywhere";
      if ("translation" in result) {
        // The response is model output. Inserting it as text preserves markup
        // in the original and keeps generated HTML inert.
        output.textContent = result.translation;
      } else {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.lang = "zh-CN";
        retry.textContent = "翻译失败 · 重试";
        retry.title = result.error;
        retry.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.isTrusted || paragraph.output !== output) return;
          output.remove();
          paragraph.output = null;
          this.translateNearby();
        });
        output.append(retry);
      }
      this.outputs.add(output);
      paragraph.output = output;
      placeOutput(element, output, before);
    }
  }

  let page: PageTranslation | null = null;
  let suspendedPage: PageTranslation | null = null;
  chrome.runtime.onMessage.addListener((command: PageTranslationCommand, sender, respond) => {
    if (sender.id !== chrome.runtime.id || command.type !== "toggle-page") return;
    let status: PageTranslationStatus;
    if (globalThis.transformAgentSelection?.close()) {
      status = "off";
    } else if (page) {
      page.stop();
      page = null;
      status = "off";
    } else if (!command.hasKey) {
      status = "needs-key";
    } else if (globalThis.transformAgentSelection?.open(command.maxSourceLength, command.targetLanguage)) {
      status = "selection";
    } else {
      page = new PageTranslation(command.maxSourceLength, command.targetLanguage);
      page.start();
      status = "on";
    }
    respond(status);
  });
  // Only the browser can suspend or restore an enabled translation session.
  addEventListener("pagehide", (event) => {
    if (!event.isTrusted) return;
    globalThis.transformAgentSelection?.close();
    suspendedPage = event.persisted ? page : null;
    if (event.persisted) page?.suspend();
    else page?.stop();
    page = null;
  });
  addEventListener("pageshow", (event) => {
    if (!event.isTrusted || !event.persisted) return;
    const restored = suspendedPage;
    suspendedPage = null;
    if (page || !restored) return;
    page = restored;
    page.start();
    const notice: PageTranslationNotice = { type: "page-resumed" };
    void chrome.runtime.sendMessage(notice).catch(() => {});
  });
})();
