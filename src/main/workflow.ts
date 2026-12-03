/**
 * Application entry point and selection-to-translation workflow.
 *
 * Ported from the Python reference (`transformagent/app.py`): the tray offers
 * capture, clipboard translation and settings. A selection runs OCR on the
 * worker thread, and both sources stream into the same floating window.
 */

import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { app, clipboard, Menu, Notification, Tray, nativeImage, screen, type BrowserWindow, type Display } from "electron";
import { OcrQueue } from "../ocr-worker/ocr-queue.js";
import { inspectClipboardImage, type ClipboardImage } from "../core/clipboard-image.js";
import { inspectClipboardText } from "../core/clipboard-text.js";
import { Shortcut } from "../core/hotkey.js";
import { DEFAULT_HOTKEY } from "../core/hotkey.js";
import type { Rect, ScreenFrame } from "../core/geometry.js";
import { Settings } from "../core/settings.js";
import type { TranslationClient, TranslationConfig, TranslationRequest } from "../core/translation.js";
import { MAX_SOURCE_LENGTH } from "../core/translation-limits.js";
import { modelDirectory } from "../platform/app-paths.js";
import { WindowsCredentialStore } from "../platform/credentials.js";
import { WindowsEnvironment } from "../platform/environment.js";
import { GlobalHotkey } from "../platform/global-hotkey.js";
import { captureAtCursor, flushDesktop } from "../platform/screen.js";
import { JsonSettingsStore } from "../platform/settings-store.js";
import { createDesktopTranslationClient } from "../platform/translation-client.js";
import { openHotkeyDialog, openSettingsDialog } from "../ui/dialogs.js";
import { SelectionOverlay } from "../ui/overlay.js";
import { iconPath } from "../ui/paths.js";
import { TranslationWindow, type CopyFormat } from "../ui/translation-window.js";
import { SubtitleWorkflow } from "./subtitle-workflow.js";

const SENTENCE_END = /[。！？!?]|\.(?=\s)/;

export interface WorkflowDeps {
  settings?: Settings;
  client?: TranslationClient;
  ocrDirectory?: string;
  readClipboardText?: () => Promise<string>;
  readClipboardImage?: () => Promise<ClipboardImage>;
  writeClipboardText?: (text: string) => Promise<void>;
  captureScreen?: typeof captureAtCursor;
}

export class Workflow {
  private readonly settings: Settings;
  private readonly client: TranslationClient;
  private readonly subtitles: SubtitleWorkflow;
  private readonly readClipboardText: () => Promise<string>;
  private readonly readClipboardImage: () => Promise<ClipboardImage>;
  private readonly writeClipboardText: (text: string) => Promise<void>;
  private readonly captureScreen: typeof captureAtCursor;
  private readonly window: TranslationWindow;
  private readonly overlay = new SelectionOverlay();
  private readonly hotkey: GlobalHotkey;
  private readonly tray: Tray;
  private readonly ocr: OcrQueue;
  private captureLabel = "框选翻译";
  private request: TranslationRequest | null = null;
  private requestId = 0;
  private source = "";
  private sourceDeadlineMs: number | undefined;
  private ocrRunning = false;
  private emptyOcrMessage = "未识别到文字，请重新框选。";
  private pending: { requestId: number; image: Uint8Array } | null = null;
  private started = 0;
  private firstSentence = false;
  private received = "";
  private completedTranslation: { original: string; translated: string } | null = null;
  private copying = false;

  constructor(deps: WorkflowDeps = {}) {
    this.settings =
      deps.settings ??
      new Settings({
        store: new JsonSettingsStore(join(app.getPath("userData"), "settings.json")),
        credentials: new WindowsCredentialStore(),
        env: new WindowsEnvironment(),
      });
    this.client = deps.client ?? createDesktopTranslationClient();
    this.subtitles = new SubtitleWorkflow(this.client, () => this.settings.config());
    this.readClipboardText = deps.readClipboardText ?? (() => clipboard.readText());
    this.readClipboardImage = deps.readClipboardImage ?? (async () => inspectClipboardImage(await clipboard.read()));
    this.writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text));
    this.captureScreen = deps.captureScreen ?? captureAtCursor;
    this.window = new TranslationWindow({
      onDismiss: () => this.dismiss(),
      onRetry: () => this.translate(),
      onConfigure: () => this.openSettings(),
      onCopy: (format) => this.copyTranslation(format),
    });
    this.ocr = new OcrQueue(deps.ocrDirectory ?? modelDirectory());
    this.ocr.onResult = (result) =>
      this.onOcrFinished(result.requestId, result.text, result.error);
    this.hotkey = new GlobalHotkey(() => this.select());
    let shortcut: Shortcut;
    try {
      shortcut = Shortcut.parse(this.settings.hotkey());
    } catch {
      shortcut = Shortcut.parse(DEFAULT_HOTKEY);
    }
    this.hotkey.register(shortcut);
    this.tray = new Tray(nativeImage.createFromPath(iconPath));
    this.tray.setContextMenu(this.buildMenu());
    this.updateHotkeyLabel();
    if (!this.hotkey.active) {
      this.notify("无法启用全局快捷键。可在托盘里修改快捷键或直接开始框选。");
    }
  }

  private buildMenu(): Menu {
    return Menu.buildFromTemplate([
      {
        label: this.captureLabel,
        click: () => this.select(),
      },
      {
        label: "翻译剪贴板文字",
        click: () => this.translateClipboard(),
      },
      {
        label: "翻译剪贴板图片",
        click: () => this.translateClipboardImage(),
      },
      {
        label: "快捷键设置",
        click: () => this.openHotkeySettings(),
      },
      {
        label: "设置",
        click: () => this.openSettings(),
      },
      {
        label: "翻译 SRT 字幕",
        click: () => this.subtitles.open(),
      },
      { type: "separator" },
      {
        label: "退出",
        click: () => app.quit(),
      },
    ]);
  }

  notify(message: string): void {
    new Notification({ title: "TransformAgent", body: message }).show();
  }

  updateHotkeyLabel(): void {
    const shortcut = this.hotkey.shortcut;
    this.tray.setToolTip(shortcut ? `TransformAgent · ${shortcut}` : "TransformAgent");
    this.captureLabel = shortcut ? `框选翻译（${shortcut}）` : "框选翻译";
    this.tray.setContextMenu(this.buildMenu());
  }

  openHotkeySettings(): Promise<BrowserWindow> {
    return openHotkeyDialog(
      {
        currentText: this.settings.hotkey(),
        parse: (text) => Shortcut.parse(text),
        register: (shortcut) => this.hotkey.register(shortcut),
        updateLabel: () => this.updateHotkeyLabel(),
        save: (text) => this.settings.saveHotkey(text),
      },
      this.parentWindow(),
    );
  }

  async select(): Promise<void> {
    if (this.overlay.visible) {
      this.overlay.close();
      return;
    }
    const previousWindowVisible = this.window.visible;
    this.dismiss();
    const requestId = this.requestId;
    if (previousWindowVisible) {
      flushDesktop();
    }
    try {
      const { display, frame } = await this.captureScreen();
      if (requestId !== this.requestId) return;
      await this.overlay.open(frame, display, {
        onSelected: (rect) => {
          if (requestId === this.requestId) this.onSelected(frame, display, rect);
        },
        onCancelled: () => {
          // The overlay manager already closed the window.
        },
      });
    } catch {
      if (requestId === this.requestId) this.notify("截取屏幕失败，请重试。");
    }
  }

  private openClipboardWindow(status: string): number {
    this.overlay.close();
    this.dismiss();
    const requestId = this.requestId;
    this.started = performance.now();

    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const size = { width: 1, height: 1 };
    this.window.open(display, { ...point, ...size }, size, status);
    return requestId;
  }

  async translateClipboard(): Promise<void> {
    const requestId = this.openClipboardWindow("正在读取剪贴板…");
    let text: string;
    try {
      text = await this.readClipboardText();
    } catch {
      if (requestId === this.requestId) this.window.setStatus("无法读取剪贴板，请重新复制文字。");
      return;
    }
    if (requestId !== this.requestId) return;

    const clipboardText = inspectClipboardText(text);
    if (clipboardText.kind === "empty") {
      this.window.setStatus("剪贴板中没有可翻译的文字，请先复制文本。");
    } else if (clipboardText.kind === "too-long") {
      this.window.setStatus(`剪贴板文字超过 ${MAX_SOURCE_LENGTH} 字符，请分段翻译。`);
    } else {
      this.window.setPreferredSize(clipboardText.size);
      this.translateSource(text, clipboardText.deadlineMs);
    }
  }

  async translateClipboardImage(): Promise<void> {
    const requestId = this.openClipboardWindow("正在读取剪贴板图片…");
    let image: ClipboardImage;
    try {
      image = await this.readClipboardImage();
    } catch {
      if (requestId === this.requestId) this.window.setStatus("无法读取剪贴板图片，请重新复制。");
      return;
    }
    if (requestId !== this.requestId) return;

    switch (image.kind) {
      case "missing":
        this.window.setStatus("剪贴板中没有可识别的图片，请先复制图片。");
        break;
      case "invalid":
        this.window.setStatus("剪贴板图片格式无效，请重新复制图片。");
        break;
      case "too-large":
        this.window.setStatus("剪贴板图片太大，请复制较小的图片。");
        break;
      case "image":
        this.window.setStatus("正在识别剪贴板图片…");
        this.enqueueOcr(image.png, "未在图片中识别到文字，请重新复制清晰的图片。");
        break;
    }
  }

  private onSelected(frame: ScreenFrame, display: Display, rect: Rect): void {
    this.started = performance.now();
    const anchor: Rect = {
      x: rect.x + display.bounds.x,
      y: rect.y + display.bounds.y,
      width: rect.width,
      height: rect.height,
    };
    const cropped = frame.crop(rect, display.size.width, display.size.height);
    this.window.open(display, anchor, { width: rect.width, height: rect.height });
    this.enqueueOcr(encodePng(cropped.data, cropped.width, cropped.height));
  }

  private enqueueOcr(image: Uint8Array, emptyMessage = "未识别到文字，请重新框选。"): void {
    this.emptyOcrMessage = emptyMessage;
    if (this.ocrRunning) {
      // Keep just the latest crop while a previous native inference exits.
      this.pending = { requestId: this.requestId, image };
    } else {
      this.runOcr(this.requestId, image);
    }
  }

  private runOcr(requestId: number, image: Uint8Array): void {
    this.ocrRunning = true;
    this.ocr.submit(requestId, image);
  }

  private onOcrFinished(requestId: number, text: string, error: string): void {
    this.ocrRunning = false;
    if (this.pending !== null) {
      const pending = this.pending;
      this.pending = null;
      this.runOcr(pending.requestId, pending.image);
    }
    if (requestId !== this.requestId) return;
    this.logElapsed("ocr");
    if (error) {
      this.window.setStatus(error);
    } else if (!text.trim()) {
      this.window.setStatus(this.emptyOcrMessage);
    } else {
      this.translateSource(text);
    }
  }

  private translateSource(text: string, deadlineMs?: number): void {
    this.source = text;
    this.sourceDeadlineMs = deadlineMs;
    this.window.setOriginal(text);
    this.translate();
  }

  translate(): void {
    if (!this.source) return;
    this.completedTranslation = null;
    let config: TranslationConfig;
    try {
      config = this.settings.config();
    } catch {
      this.window.setStatus("无法读取 API 设置，请检查配置。", { configure: true });
      return;
    }
    if (!config.key) {
      this.window.setStatus("请配置 API Key 后重试。", { retry: true, configure: true });
      return;
    }
    this.cancelTranslation();
    this.received = "";
    this.firstSentence = false;
    this.window.clearTranslation();
    this.window.setStatus("正在翻译…");
    const requestId = this.requestId;
    const request = this.client.start(config, this.source, { deadlineMs: this.sourceDeadlineMs });
    this.request = request;
    request.onDelta = (text) => this.onDelta(requestId, text);
    request.onSucceeded = () => this.onTranslated(requestId);
    request.onFailed = (message) => this.onError(requestId, message);
  }

  private onDelta(requestId: number, text: string): void {
    if (requestId === this.requestId) {
      this.window.appendTranslation(text);
      this.received += text;
      if (!this.firstSentence && SENTENCE_END.test(this.received)) {
        this.firstSentence = true;
        this.logElapsed("first_sentence");
      }
    }
  }

  private onTranslated(requestId: number): void {
    if (requestId === this.requestId) {
      this.request = null;
      if (!this.firstSentence) {
        this.logElapsed("first_sentence");
      }
      this.logElapsed("complete");
      this.completedTranslation = { original: this.source, translated: this.received };
      this.window.setStatus("翻译完成", { copy: this.copying ? "busy" : "ready" });
    }
  }

  private onError(requestId: number, message: string): void {
    if (requestId === this.requestId) {
      this.request = null;
      this.window.setStatus(message, { retry: true, configure: true });
    }
  }

  private async copyTranslation(format: CopyFormat): Promise<void> {
    const completed = this.completedTranslation;
    if (!completed || this.copying) return;
    const text = format === "bilingual" ? `${completed.original}\n\n${completed.translated}` : completed.translated;
    this.copying = true;
    this.window.setStatus("正在复制…", { copy: "busy" });
    let message = format === "bilingual" ? "双语文本已复制。" : "译文已复制。";
    try {
      await this.writeClipboardText(text);
    } catch {
      message = "复制失败，请重试。";
    } finally {
      this.copying = false;
    }

    if (this.completedTranslation === completed) {
      this.window.setStatus(message, { copy: "ready" });
    } else if (this.completedTranslation) {
      // The earlier write can finish after a newer translation is displayed.
      this.window.setStatus("翻译完成", { copy: "ready" });
    }
  }

  private logElapsed(phase: string): void {
    console.log(`${phase} elapsed_ms=${Math.round(performance.now() - this.started)}`);
  }

  private cancelTranslation(): void {
    if (this.request !== null) {
      this.request.cancel();
      this.request = null;
    }
  }

  dismiss(): void {
    this.requestId += 1;
    this.source = "";
    this.sourceDeadlineMs = undefined;
    this.completedTranslation = null;
    this.pending = null;
    this.cancelTranslation();
    this.window.hide();
  }

  openSettings(): void {
    void openSettingsDialog(
      this.settings,
      this.parentWindow(),
      () => {
        if (this.source) this.translate();
      },
    );
  }

  private parentWindow(): BrowserWindow | null {
    return this.window.visible ? this.window.browserWindow : null;
  }
  close(): void {
    this.subtitles.cancel();
    this.overlay.close();
    this.dismiss();
    this.hotkey.close();
    this.tray.destroy();
    this.window.close();
    void this.ocr.close();
  }
}

function encodePng(data: Uint8Array, width: number, height: number): Uint8Array {
  const bitmap = nativeImage.createFromBitmap(Buffer.from(data), { width, height });
  const png = bitmap.toPNG();
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}
