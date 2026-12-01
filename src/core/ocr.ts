/**
 * Local OCR and reading-order text reconstruction.
 *
 * Ported from the Python reference (`transformagent/ocr.py`): the engine is
 * RapidOCR on PP-OCRv5 mobile ONNX models, one worker runs it. The TypeScript
 * engine (`ppu-paddle-ocr`) recognizes each detected box separately
 * (`strategy: "per-box"`), so the same-line merge below can join fragments
 * exactly like the reference does. The character dictionary is read from the
 * recognition model's embedded metadata (`onnx-metadata.ts`), which is the
 * same dictionary RapidOCR uses for these weights.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PaddleOcrService, type RecognitionResult } from "ppu-paddle-ocr";
import { extractModelCharacters } from "./onnx-metadata.js";

export const MODEL_NAMES = [
  "ch_PP-OCRv5_det_mobile.onnx",
  "ch_PP-OCRv5_rec_mobile.onnx",
] as const;

/** The models are downloaded by scripts/prepare-models.ts; not in the repo. */
export class MissingModelError extends Error {}

export interface RecognizedItem {
  text: string;
  box: { x: number; y: number; width: number; height: number };
}

interface TextLine {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// Normalize distances by detected text-box height so the rules apply across
// font sizes and display scales. The wide-gap fallback covers short samples
// where there are too few ordinary line gaps to infer the local spacing.
const SAME_LINE_CENTER_TOLERANCE = 0.5;
const LEFT_ALIGNMENT_TOLERANCE = 0.5;
const MAX_LINE_HEIGHT_RATIO = 1.5;
const MAX_LINE_OVERLAP = 0.2;
const MAX_WRAP_GAP = 1.25;
const FALLBACK_PARAGRAPH_GAP = 1.75;
const PARAGRAPH_GAP_MARGIN = 0.8;
const MIN_WRAP_WIDTH_RATIO = 0.8;

const LATIN_TEXT = /^(?=.*\p{Script=Latin})[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\p{Zs}]+$/u;
const BARE_WORD = /^[\p{L}\p{M}]+$/u;
const NON_PROSE = /[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{Zs}\p{Sc}°]|[{}\[\]<>\\=|`]|\s--\w/u;
const SENTENCE_END = /[.!?:;…]["'”’)]*$/;
const WORD_HYPHEN = /\p{L}[-\u2010]$/u;

function alignedGap(previous: TextLine, next: TextLine): number | null {
  const before = previous.text.trim();
  const after = next.text.trim();
  if (!LATIN_TEXT.test(before) || !LATIN_TEXT.test(after)) return null;
  // Consecutive unpunctuated one-word labels retain their original line break.
  if (BARE_WORD.test(before) && BARE_WORD.test(after)) return null;

  const height = Math.max(previous.bottom - previous.top, 1);
  const nextHeight = Math.max(next.bottom - next.top, 1);
  const smallerHeight = Math.min(height, nextHeight);
  const gap = (next.top - previous.bottom) / height;
  if (
    next.top <= previous.top ||
    Math.abs(next.left - previous.left) > LEFT_ALIGNMENT_TOLERANCE * smallerHeight ||
    Math.max(height, nextHeight) > MAX_LINE_HEIGHT_RATIO * smallerHeight ||
    gap < -MAX_LINE_OVERLAP
  ) {
    return null;
  }
  return gap;
}

function softWrapSeparator(previous: TextLine, next: TextLine, gap: number, widest: number): string {
  const before = previous.text.trim();
  const after = next.text.trim();
  // A short line can be a list item even when OCR missed its bullet. Compare
  // with the width of this paragraph before treating it as a visual wrap.
  if (
    gap > MAX_WRAP_GAP ||
    previous.right - previous.left < widest * MIN_WRAP_WIDTH_RATIO ||
    !/^\p{Script=Latin}/u.test(before) ||
    !/^\p{Ll}/u.test(after) ||
    NON_PROSE.test(before) ||
    NON_PROSE.test(after) ||
    SENTENCE_END.test(before) ||
    before.split(/\s+/).length < 3
  ) {
    return "\n";
  }
  // A printed hyphen may belong to a compound, so keep the glyph and join
  // the continuation directly to it.
  return WORD_HYPHEN.test(before) ? "" : " ";
}

function paragraphGap(gaps: readonly number[]): number {
  // Exclude likely paragraph gaps and ignore overlap when estimating ordinary
  // inter-line spacing. The median tolerates some variation in OCR box padding.
  const ordinary = gaps.filter((gap) => gap >= 0 && gap <= MAX_WRAP_GAP).sort((a, b) => a - b);
  if (ordinary.length < 2) return FALLBACK_PARAGRAPH_GAP;
  const lower = Math.floor((ordinary.length - 1) / 2);
  const upper = Math.floor(ordinary.length / 2);
  const median = (ordinary[lower] + ordinary[upper]) / 2;
  return Math.min(FALLBACK_PARAGRAPH_GAP, median + PARAGRAPH_GAP_MARGIN);
}

function formatRun(lines: readonly TextLine[], gaps: readonly number[]): string {
  const threshold = paragraphGap(gaps);
  const paragraphs: string[] = [];
  let start = 0;
  for (let end = 1; end <= lines.length; end++) {
    if (end < lines.length && gaps[end - 1] <= threshold) continue;
    const paragraph = lines.slice(start, end);
    const widest = paragraph.reduce((width, line) => Math.max(width, line.right - line.left), 1);
    const text = paragraph.map((line, index) => {
      if (index === 0) return line.text;
      return softWrapSeparator(paragraph[index - 1], line, gaps[start + index - 1], widest) + line.text;
    });
    paragraphs.push(text.join(""));
    start = end;
  }
  return paragraphs.join("\n\n");
}

/**
 * The engine returns regions in reading order, and one visual line may have
 * several boxes. Assemble the lines before looking for wrapped paragraphs.
 */
export function mergeLines(items: readonly RecognizedItem[]): string {
  const lines: TextLine[] = [];
  let previous: { left: number; center: number; height: number } | null = null;
  for (const item of items) {
    const top = item.box.y;
    const bottom = item.box.y + item.box.height;
    const left = item.box.x;
    const right = left + item.box.width;
    const center = (top + bottom) / 2;
    const height = Math.max(bottom - top, 1);
    const sameLine =
      previous !== null &&
      left > previous.left &&
      Math.abs(center - previous.center) < SAME_LINE_CENTER_TOLERANCE * Math.max(height, previous.height);
    if (sameLine) {
      const line = lines[lines.length - 1];
      line.text += ` ${item.text}`;
      line.right = Math.max(line.right, right);
      line.top = Math.min(line.top, top);
      line.bottom = Math.max(line.bottom, bottom);
    } else {
      lines.push({ text: item.text, left, right, top, bottom });
    }
    previous = { left, center, height };
  }

  const runs: string[] = [];
  for (let start = 0; start < lines.length;) {
    const gaps: number[] = [];
    let end = start + 1;
    while (end < lines.length) {
      const gap = alignedGap(lines[end - 1], lines[end]);
      if (gap === null) break;
      gaps.push(gap);
      end++;
    }
    runs.push(formatRun(lines.slice(start, end), gaps));
    start = end;
  }
  return runs.join("\n");
}

// Warm-up image ("Local OCR" on white) embedded so first use does not pay the
// engine's cold-start cost: rendering is warmed together with both models.
const WARM_IMAGE_BASE64 =
  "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";

function toArrayBuffer(image: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (image instanceof ArrayBuffer) return image;
  return image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength) as ArrayBuffer;
}

export class Recognizer {
  private readonly directory: string;
  private service: PaddleOcrService | null = null;

  constructor(directory: string) {
    this.directory = directory;
  }

  /** Load both models and warm them once. */
  async warm(): Promise<void> {
    await this.recognize(Buffer.from(WARM_IMAGE_BASE64, "base64"));
  }

  async recognize(image: Uint8Array | ArrayBuffer): Promise<string> {
    const service = await this.ensureService();
    const result = await service.recognize(toArrayBuffer(image), {
      strategy: "per-box",
      flatten: true,
      // Mirrors RapidOCR's default text_score of 0.5.
      minimumConfidence: 0.5,
      // The engine's batched recognition garbles later crops with these
      // RapidAI weights (the recognition model has a dynamic width); one crop
      // per inference matches the reference's per-box results.
      recBatchSize: 1,
    });
    const items: RecognizedItem[] = ("results" in result ? result.results : []).map(
      (entry: RecognitionResult) => ({ text: entry.text, box: entry.box }),
    );
    return mergeLines(items);
  }

  async destroy(): Promise<void> {
    const service = this.service;
    this.service = null;
    await service?.destroy();
  }

  private async ensureService(): Promise<PaddleOcrService> {
    if (this.service) return this.service;
    const detection = join(this.directory, MODEL_NAMES[0]);
    const recognition = join(this.directory, MODEL_NAMES[1]);
    if (!existsSync(detection) || !existsSync(recognition)) {
      throw new MissingModelError("缺少 OCR 模型，请先运行项目的模型准备命令。");
    }
    const characters = extractModelCharacters(new Uint8Array(await readFile(recognition)));
    if (!characters || characters.length === 0) {
      throw new Error("识别模型缺少内嵌词典。");
    }
    const service = new PaddleOcrService({
      model: {
        detection,
        recognition,
        charactersDictionary: new TextEncoder().encode(characters.join("\n")).buffer,
      },
      // Mirrors Det.limit_side_len = 1280 / limit_type = "max".
      detection: { maxSideLength: 1280 },
    });
    await service.initialize();
    this.service = service;
    return service;
  }
}
