import { dialog } from "electron";
import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, open, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  encodeSubtitleBatch, parseSrt, parseSubtitleReply, renderBilingualSrt, subtitleBatches,
  SubtitleFormatError, type SubtitleCue,
} from "../core/subtitles.js";
import type { TranslationClient, TranslationConfig } from "../core/translation.js";

const TITLE = "字幕文件翻译";
const MAX_FILE_BYTES = 1024 * 1024;
const FILTERS = [{ name: "SubRip 字幕", extensions: ["srt"] }];

class SubtitleWorkflowError extends Error {}

async function readSubtitle(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new SubtitleWorkflowError("请选择不超过 1 MiB 的 SRT 文件。");

    // Read at most one extra byte so a file that grows during the read still
    // cannot exceed the input budget.
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_FILE_BYTES) throw new SubtitleWorkflowError("请选择不超过 1 MiB 的 SRT 文件。");
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
    } catch {
      throw new SubtitleWorkflowError("无法读取字幕编码，请先将 SRT 另存为 UTF-8。");
    }
  } finally {
    await file.close();
  }
}

function alreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

async function requireNewOutput(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  throw new SubtitleWorkflowError("目标文件已存在，请选择新的文件名。");
}

async function writeNewSubtitle(path: string, text: string, signal: AbortSignal): Promise<void> {
  const stagingDirectory = await mkdtemp(join(dirname(path), ".transformagent-srt-"));
  const stagingFile = join(stagingDirectory, "subtitles.srt");
  try {
    await writeFile(stagingFile, text, "utf8");
    signal.throwIfAborted();
    // Keep an existing file safe even if it appeared during translation.
    await copyFile(stagingFile, path, constants.COPYFILE_EXCL);
  } finally {
    await unlink(stagingFile).catch(() => {});
    await rmdir(stagingDirectory).catch(() => {});
  }
}

function translateBatch(
  client: TranslationClient, config: TranslationConfig, batch: readonly SubtitleCue[], signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = client.start(config, encodeSubtitleBatch(batch), { format: "subtitle-batch", deadlineMs: 90_000 });
    let response = "";

    const abort = () => {
      request.cancel();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    request.onDelta = (fragment) => { response += fragment; };
    request.onSucceeded = () => {
      signal.removeEventListener("abort", abort);
      resolve(response);
    };
    request.onFailed = (message) => {
      signal.removeEventListener("abort", abort);
      reject(new SubtitleWorkflowError(message));
    };
  });
}

export class SubtitleWorkflow {
  private job: AbortController | null = null;

  constructor(private readonly client: TranslationClient, private readonly readConfig: () => TranslationConfig) {}

  cancel(): void {
    this.job?.abort();
  }

  async open(): Promise<void> {
    if (this.job) return;
    const job = new AbortController();
    this.job = job;
    try {
      const input = await dialog.showOpenDialog({ title: "选择 SRT 字幕", properties: ["openFile"], filters: FILTERS });
      if (input.canceled || !input.filePaths[0] || job.signal.aborted) return;
      const inputPath = input.filePaths[0];
      const document = parseSrt(await readSubtitle(inputPath));
      const batches = subtitleBatches(document.cues);
      if (job.signal.aborted) return;

      const config = this.getConfig();
      const output = await dialog.showSaveDialog({
        title: "保存双语字幕",
        defaultPath: join(dirname(inputPath), basename(inputPath, extname(inputPath)) + ".bilingual.srt"),
        filters: FILTERS,
      });
      if (output.canceled || !output.filePath || job.signal.aborted) return;
      await requireNewOutput(output.filePath);
      if (job.signal.aborted) return;

      const translations = await this.translateWithProgress(job, config, batches, document.cues.length);
      if (job.signal.aborted) return;
      try {
        await writeNewSubtitle(output.filePath, renderBilingualSrt(document, translations), job.signal);
      } catch (error) {
        if (alreadyExists(error)) throw new SubtitleWorkflowError("目标文件已存在，请选择新的文件名。");
        throw error;
      }
      if (!job.signal.aborted) {
        await dialog.showMessageBox({ type: "info", title: TITLE, message: "双语字幕已保存。", detail: basename(output.filePath) });
      }
    } catch (error) {
      if (!job.signal.aborted) {
        const message = error instanceof SubtitleWorkflowError || error instanceof SubtitleFormatError
          ? error.message
          : "无法处理字幕文件，请检查读取和保存权限后重试。";
        await dialog.showMessageBox({ type: "error", title: TITLE, message }).catch(() => {});
      }
    } finally {
      this.job = null;
    }
  }

  private getConfig(): TranslationConfig {
    let config: TranslationConfig;
    try {
      config = this.readConfig();
    } catch {
      throw new SubtitleWorkflowError("无法读取翻译设置，请检查 API 配置。");
    }
    if (!config.key) throw new SubtitleWorkflowError("请先在托盘设置中配置 API 密钥。");
    if (config.model.startsWith("qwen-mt-")) {
      throw new SubtitleWorkflowError("当前模型不支持字幕 JSON 输出，请在设置中选择支持结构化输出的模型。");
    }
    return config;
  }

  private async translateWithProgress(
    job: AbortController, config: TranslationConfig, batches: readonly SubtitleCue[][], cueCount: number,
  ): Promise<Map<number, string>> {
    const progress = new AbortController();
    const closed = dialog.showMessageBox({
      type: "info", title: TITLE, message: `正在翻译 ${cueCount} 段字幕…`,
      detail: "字幕翻译完成后会保存到新文件。", buttons: ["取消"], signal: progress.signal,
    }).then(() => {
      if (!progress.signal.aborted) job.abort();
    }, () => {
      if (!progress.signal.aborted) job.abort();
    });
    const translations = new Map<number, string>();
    try {
      for (const batch of batches) {
        const response = await translateBatch(this.client, config, batch, job.signal);
        for (const [id, text] of parseSubtitleReply(response, batch)) translations.set(id, text);
      }
      return translations;
    } finally {
      progress.abort();
      await closed;
    }
  }
}
