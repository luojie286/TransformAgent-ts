import { MAX_SOURCE_LENGTH } from "./translation-limits.js";

const MAX_BATCH_CUES = 20;
const TIMING = /^\d{2,}:[0-5]\d:[0-5]\d,\d{3}[ \t]*-->[ \t]*\d{2,}:[0-5]\d:[0-5]\d,\d{3}(?:[ \t]+.*)?$/;

export class SubtitleFormatError extends Error {}

interface SrtCue {
  numberLine: string;
  timingLine: string;
  text: string;
}

export interface SrtDocument {
  hasBom: boolean;
  newline: "\n" | "\r\n" | "\r";
  cues: SrtCue[];
}

export interface SubtitleCue {
  id: number;
  text: string;
}

export function parseSrt(text: string): SrtDocument {
  const hasBom = text.startsWith("\uFEFF");
  let newline: SrtDocument["newline"] = "\n";
  if (text.includes("\r\n")) newline = "\r\n";
  else if (!text.includes("\n") && text.includes("\r")) newline = "\r";
  const body = (hasBom ? text.slice(1) : text).replace(/\r\n?/g, "\n");
  const cues: SrtCue[] = [];
  let lines: string[] = [];
  const appendCue = () => {
    if (!lines.length) return;
    const [numberLine, timingLine, ...caption] = lines;
    if (!/^\d+$/.test(numberLine.trim()) || !timingLine || !TIMING.test(timingLine.trim()) || !caption.length) {
      throw new SubtitleFormatError(`第 ${cues.length + 1} 段字幕的编号、时间轴或正文无效。`);
    }
    cues.push({ numberLine, timingLine, text: caption.join("\n") });
    lines = [];
  };

  for (const line of body.split("\n")) {
    if (line.trim()) lines.push(line);
    else appendCue();
  }
  appendCue();
  if (!cues.length) throw new SubtitleFormatError("SRT 文件中没有字幕。");
  return { hasBom, newline, cues };
}

export function encodeSubtitleBatch(cues: readonly SubtitleCue[]): string {
  return JSON.stringify({ cues });
}

export function subtitleBatches(cues: readonly SrtCue[]): SubtitleCue[][] {
  const batches: SubtitleCue[][] = [];
  let batch: SubtitleCue[] = [];
  for (const [index, cue] of cues.entries()) {
    // The positional ID is private to this export. The original SRT sequence
    // numbers may be repeated and are preserved in the output.
    const entry = { id: index + 1, text: cue.text };
    if (encodeSubtitleBatch([entry]).length > MAX_SOURCE_LENGTH) {
      throw new SubtitleFormatError(`第 ${entry.id} 段字幕过长，请先拆分该段。`);
    }
    if (batch.length === MAX_BATCH_CUES || encodeSubtitleBatch([...batch, entry]).length > MAX_SOURCE_LENGTH) {
      batches.push(batch);
      batch = [];
    }
    batch.push(entry);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSubtitleReply(response: string, batch: readonly SubtitleCue[]): Map<number, string> {
  const formatError = () => new SubtitleFormatError("模型返回的字幕编号或译文无效，请重试。");
  let data: unknown;
  try {
    data = JSON.parse(response);
  } catch {
    throw formatError();
  }
  if (!isRecord(data) || !Array.isArray(data.cues) || data.cues.length !== batch.length) throw formatError();

  const expected = new Set(batch.map(({ id }) => id));
  const translations = new Map<number, string>();
  for (const item of data.cues as unknown[]) {
    if (!isRecord(item) || typeof item.id !== "number" || !expected.delete(item.id) ||
        typeof item.text !== "string" || !item.text.trim()) {
      throw formatError();
    }
    // Use the parser's whitespace rule so a translation cannot split a cue.
    const lines = item.text.replace(/\r\n?/g, "\n").split("\n");
    translations.set(item.id, lines.filter((line) => line.trim()).join("\n").trim());
  }
  return translations;
}

export function renderBilingualSrt(document: SrtDocument, translations: ReadonlyMap<number, string>): string {
  const blocks = document.cues.map((cue, index) => {
    const translation = translations.get(index + 1);
    if (!translation) throw new SubtitleFormatError(`第 ${index + 1} 段字幕没有译文。`);
    return [cue.numberLine, cue.timingLine, cue.text, translation].join("\n");
  });
  const body = (blocks.join("\n\n") + "\n").replaceAll("\n", document.newline);
  return document.hasBom ? "\uFEFF" + body : body;
}
