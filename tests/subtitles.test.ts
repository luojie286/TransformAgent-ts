import { expect, it } from "vitest";
import { encodeSubtitleBatch, parseSrt, parseSubtitleReply, renderBilingualSrt, subtitleBatches } from "../src/core/subtitles.js";
import { DEEPSEEK_ENDPOINT, requestPayload, TranslationClient } from "../src/core/translation.js";

const timing = "00:00:01,000 --> 00:00:02,500 X1:10 X2:20";
const crlf = "\r\n";
const source = ["7", timing, "First line.", " Second line.", "", "7", timing, "Third line.", ""].join(crlf);

it("preserves source numbering, timing settings, BOM and CRLF in bilingual text", () => {
  const document = parseSrt("\uFEFF" + source);
  expect(document.hasBom).toBe(true);
  expect(document.newline).toBe(crlf);
  expect(document.cues).toEqual([
    { numberLine: "7", timingLine: timing, text: "First line.\n Second line." },
    { numberLine: "7", timingLine: timing, text: "Third line." },
  ]);
  const [batch] = subtitleBatches(document.cues);
  const reply = JSON.stringify({ cues: [
    { id: 2, text: " 后一句。 " },
    { id: 1, text: "第一行。\r\n\r\n\u3000\r\n第二行。" },
  ] });
  const translated = parseSubtitleReply(reply, batch);
  expect(renderBilingualSrt(document, translated)).toBe("\uFEFF" + [
    "7", timing, "First line.", " Second line.", "第一行。", "第二行。", "", "7", timing, "Third line.", "后一句。", "",
  ].join(crlf));
});

it("preserves carriage return line endings", () => {
  const document = parseSrt(["1", timing, "First line.", ""].join("\r"));
  const bilingual = renderBilingualSrt(document, new Map([[1, "第一行。"]]));
  expect(bilingual).toBe(["1", timing, "First line.", "第一行。", ""].join("\r"));
});

it.each(["", "\uFEFF", "invalid", "1\ntext without a time", `1\n${timing}`, `1\n${timing}\nA\n\ninvalid`])(
  "rejects malformed or empty SRT input %j",
  (input) => expect(() => parseSrt(input)).toThrow(/SRT 文件中没有字幕|字幕的编号、时间轴或正文无效/),
);

it("uses stable positional IDs across a 20-cue batch boundary", () => {
  const document = parseSrt(Array.from({ length: 21 }, (_, index) => `${index + 1}\n${timing}\nline ${index + 1}`).join("\n\n"));
  const batches = subtitleBatches(document.cues);
  expect(batches.map(({ length }) => length)).toEqual([20, 1]);
  expect(batches.flat()).toEqual(Array.from({ length: 21 }, (_, index) => ({ id: index + 1, text: `line ${index + 1}` })));
});

it("counts JSON escapes toward the request limit", () => {
  const text = '"'.repeat(1800);
  const document = parseSrt(`1\n${timing}\n${text}\n\n2\n${timing}\n${text}`);
  const batches = subtitleBatches(document.cues);
  expect(batches.map(({ length }) => length)).toEqual([1, 1]);
  expect(batches.every((batch) => encodeSubtitleBatch(batch).length <= 6000)).toBe(true);
  expect(() => subtitleBatches(parseSrt(`1\n${timing}\n${'"'.repeat(3000)}`).cues)).toThrow(/字幕过长/);
});

it.each([
  "not json",
  '{"cues":[{"id":1,"text":"A"}]}',
  '{"cues":[{"id":1,"text":"A"},{"id":1,"text":"B"}]}',
  '{"cues":[{"id":1,"text":"A"},{"id":3,"text":"B"}]}',
  '{"cues":[{"id":1,"text":"A"},{"id":2,"text":"   "}]}',
])("rejects an incomplete or invalid model reply %j", (reply) => {
  expect(() => parseSubtitleReply(reply, [{ id: 1, text: "One" }, { id: 2, text: "Two" }])).toThrow(/字幕编号或译文无效/);
});

it("sends only cue IDs and text under DeepSeek's JSON output mode", () => {
  const input = '{"cues":[{"id":1,"text":"Use GitHub."}]}';
  const payload = requestPayload("deepseek-flash", input, { endpoint: DEEPSEEK_ENDPOINT, format: "subtitle-batch" });
  expect(payload).toMatchObject({ stream: true, response_format: { type: "json_object" }, thinking: { type: "disabled" } });
  expect(payload.messages).toEqual([
    { role: "system", content: expect.stringContaining("Keep every numeric id exactly once") },
    { role: "user", content: input },
  ]);
});

it("reports unsupported models without making a subtitle request", async () => {
  const client = new TranslationClient({ fetch: async () => { throw new Error("Unexpected provider request"); } });
  const request = client.start({ endpoint: "https://example.invalid", model: "qwen-mt-flash", key: "synthetic" }, "{}", {
    format: "subtitle-batch",
  });
  expect(await new Promise((resolve) => { request.onFailed = resolve; })).toContain("不支持字幕 JSON 输出");
});
