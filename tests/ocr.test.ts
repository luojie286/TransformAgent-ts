import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MissingModelError, Recognizer, mergeLines } from "../src/core/ocr.js";
import { extractModelCharacters } from "../src/core/onnx-metadata.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modelsDirectory = join(projectRoot, "models");
const fixtures = join(projectRoot, "tests", "fixtures");
const modelsPresent =
  existsSync(join(modelsDirectory, "ch_PP-OCRv5_det_mobile.onnx")) &&
  existsSync(join(modelsDirectory, "ch_PP-OCRv5_rec_mobile.onnx"));

describe("mergeLines", () => {
  it("joins same-line boxes with spaces and lines with newlines", () => {
    expect(
      mergeLines([
        { text: "This pull request", box: { x: 10, y: 0, width: 100, height: 20 } },
        { text: "fixes", box: { x: 120, y: 2, width: 40, height: 18 } },
        { text: "Run GitHub Actions", box: { x: 10, y: 40, width: 120, height: 20 } },
      ]),
    ).toBe("This pull request fixes\nRun GitHub Actions");
  });

  it("starts a new line when the reading order goes backwards", () => {
    expect(
      mergeLines([
        { text: "right", box: { x: 200, y: 0, width: 40, height: 16 } },
        { text: "left", box: { x: 10, y: 1, width: 40, height: 16 } },
      ]),
    ).toBe("right\nleft");
  });

  it("treats vertically separate boxes as different lines", () => {
    expect(
      mergeLines([
        { text: "first", box: { x: 0, y: 0, width: 50, height: 10 } },
        { text: "second", box: { x: 0, y: 30, width: 60, height: 10 } },
      ]),
    ).toBe("first\nsecond");
  });

  it("keeps a paragraph gap after joining a wrapped line", () => {
    const box = (y: number) => ({ x: 10, y, width: 440, height: 20 });
    expect(
      mergeLines([
        { text: "The release adds a search panel for browsing", box: box(0) },
        { text: "large collections without leaving the current view.", box: box(30) },
        { text: "Keyboard shortcuts work across the entire window.", box: box(95) },
      ]),
    ).toBe(
      "The release adds a search panel for browsing large collections without leaving the current view.\n\n" +
        "Keyboard shortcuts work across the entire window.",
    );
  });

  it.each([
    { kind: "indentation", second: "another indented block follows", x: 34 },
    { kind: "a list marker", second: "- review the updated changelog", x: 10 },
    { kind: "a code marker", second: "total = count(items)", x: 10 },
  ])("keeps the line break before $kind", ({ second, x }) => {
    const first = "The current implementation leaves this line unfinished";
    expect(
      mergeLines([
        { text: first, box: { x: 10, y: 0, width: 440, height: 20 } },
        { text: second, box: { x, y: 30, width: 300, height: 20 } },
      ]),
    ).toBe(`${first}\n${second}`);
  });

  it.each([
    "2. Install the new command palette and rebind shortcuts.",
    '"Keep the toolbar visible while scrolling."',
  ])("keeps a blank line after a short last line before %s", (next) => {
    expect(
      mergeLines([
        { text: "view.", box: { x: 10, y: 0, width: 52, height: 20 } },
        { text: next, box: { x: 10, y: 56, width: 440, height: 20 } },
      ]),
    ).toBe(`view.\n\n${next}`);
  });

  it.each([
    { gap: 1.2, y: 44, separator: " ", layout: "a soft wrap" },
    { gap: 1.5, y: 50, separator: "\n", layout: "one line break" },
    { gap: 1.8, y: 56, separator: "\n\n", layout: "a paragraph break" },
  ])("treats a gap of $gap line heights as $layout", ({ y, separator }) => {
    const first = "The release adds a panel for browsing";
    const second = "large collections.";
    const expected = `${first}${separator}${second}`;
    expect(
      mergeLines([
        { text: first, box: { x: 10, y: 0, width: 440, height: 20 } },
        { text: second, box: { x: 10, y, width: 440, height: 20 } },
      ]),
    ).toBe(expected);
  });

  it("finds a paragraph break by comparing the gap to local line spacing", () => {
    const box = (y: number) => ({ x: 10, y, width: 440, height: 20 });
    const [first, second, third, fourth] = [
      "The release notes describe several useful improvements.",
      "Teams can adopt the new workflow immediately.",
      "Administrators may disable the feature later.",
      "Details appear in the updated handbook.",
    ];
    const expected = `${first}\n${second}\n${third}\n\n${fourth}`;
    expect(
      mergeLines([
        { text: first, box: box(0) },
        { text: second, box: box(27) },
        { text: third, box: box(55) },
        { text: fourth, box: box(105) },
      ]),
    ).toBe(expected);
  });

  it("starts a new line before a full-width lowercase list item", () => {
    expect(
      mergeLines([
        { text: "Review the changelog before release", box: { x: 10, y: 0, width: 110, height: 20 } },
        { text: "check the migration notes.", box: { x: 10, y: 30, width: 440, height: 20 } },
      ]),
    ).toBe("Review the changelog before release\ncheck the migration notes.");
  });

  it("keeps the break before an explicit numbered item at a normal gap", () => {
    expect(
      mergeLines([
        { text: "The current implementation leaves this line unfinished", box: { x: 10, y: 0, width: 440, height: 20 } },
        { text: "3. Confirm the upgraded dependencies still pass", box: { x: 10, y: 30, width: 440, height: 20 } },
      ]),
    ).toBe(
      "The current implementation leaves this line unfinished\n3. Confirm the upgraded dependencies still pass",
    );
  });

  it("keeps a visible hyphen when joining a wrapped word", () => {
    expect(
      mergeLines([
        { text: "The dashboard now shows real-", box: { x: 10, y: 0, width: 440, height: 20 } },
        { text: "time notifications.", box: { x: 10, y: 30, width: 440, height: 20 } },
      ]),
    ).toBe("The dashboard now shows real-time notifications.");
  });

  it.each([
    { kind: "a currency symbol", first: "Prices start at $49", second: "per seat each month." },
    { kind: "a degree symbol", first: "Keep the room near 20°C", second: "while charging devices." },
  ])("joins the $kind wrap with a visible space", ({ first, second }) => {
    const expected = `${first} ${second}`;
    expect(
      mergeLines([
        { text: first, box: { x: 10, y: 0, width: 440, height: 20 } },
        { text: second, box: { x: 10, y: 30, width: 440, height: 20 } },
      ]),
    ).toBe(expected);
  });
});

describe("model prerequisites", () => {
  it("reports missing models like the reference", async () => {
    const recognizer = new Recognizer(join(fixtures, "no-models-here"));
    await expect(recognizer.recognize(new Uint8Array())).rejects.toThrow(MissingModelError);
    await expect(recognizer.recognize(new Uint8Array())).rejects.toThrow(/模型准备命令/);
  });
});

describe.skipIf(!modelsPresent)("real OCR on the fixture images", () => {
  let recognizer: Recognizer;

  beforeAll(async () => {
    recognizer = new Recognizer(modelsDirectory);
    await recognizer.warm();
  }, 120_000);

  afterAll(async () => {
    await recognizer.destroy();
  });

  it("extracts the embedded character dictionary", () => {
    const characters = extractModelCharacters(
      new Uint8Array(readFileSync(join(modelsDirectory, "ch_PP-OCRv5_rec_mobile.onnx"))),
    );
    // The same list the Python reference reads via ONNX Runtime metadata.
    expect(characters).toHaveLength(18383);
    expect(characters?.[0]).toBe("\u3000");
    expect(characters).toContain("一");
    expect(characters?.[characters.length - 1]).toBe("🕧");
  });

  it("reads the English fixture exactly like the reference", async () => {
    const text = await recognizer.recognize(await readFile(join(fixtures, "english_dark.png")));
    expect(text.split("\n")).toEqual([
      "This pull request fixes a race condition in React.",
      "Run GitHub Actions to verify the fix.",
    ]);
  });

  it("reconstructs paragraphs from wrapped English in a real image", async () => {
    const text = await recognizer.recognize(await readFile(join(fixtures, "wrapped_english.png")));
    expect(text).toBe(
      "The release adds a search panel for browsing large collections without leaving the current view.\n\n" +
        "Keyboard shortcuts work across the entire window.",
    );
  });

  it("reads the Japanese fixture", async () => {
    const text = await recognizer.recognize(await readFile(join(fixtures, "japanese_light.png")));
    expect(text.replaceAll(" ", "").split("\n")).toEqual([
      "このpullrequestはReactのraceconditionを修正します。",
      "テストを再実行してください。",
    ]);
  });

  it("does not invent text on blank images", async () => {
    const text = await recognizer.recognize(await readFile(join(fixtures, "blank_white.png")));
    expect(text).toBe("");
  });
});
