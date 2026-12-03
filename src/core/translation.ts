/**
 * Stream translations through an SSE Chat Completions request.
 *
 * Ported from the Python reference (`transformagent/translation.py`). Byte
 * level semantics of the SSE reader are preserved: events are only decoded
 * and parsed once their terminating blank line arrives, so UTF-8 sequences
 * split across network chunks are handled.
 */

import { DEFAULT_TRANSLATION_TARGET, isTranslationTarget, TRANSLATION_TARGETS, type TranslationTarget } from "./translation-targets.js";

export const BAILIAN_ENDPOINT = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
export const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
export const DEEPSEEK_ENDPOINTS = new Set([
  DEEPSEEK_ENDPOINT,
  "https://api.deepseek.com/v1/chat/completions",
]);
export const DEFAULT_MODEL = "deepseek-flash";

// 术语表按领域分组便于维护。收录标准：专有名词、缩写和有确定技术含义的复合词；
// 容易在日常文本中使用的同形词（如 Flask、Rust、Issue）交给模型按语境判断。
// 构建时展平为按长度降序的单一正则，一次扫描即可收集全部命中，长词优先保证
// "API gateway" 不会被拆成 "API"，词表扩大也不会带来逐词扫描的开销。
export const GLOSSARY: Record<string, readonly string[]> = {
  internet: [
    "GitHub", "GitLab", "Bitbucket", "pull request", "merge request",
    "GitHub Actions", "GitLab CI", "CircleCI", "Travis CI", "Jenkins",
    "npm", "PyPI", "Homebrew", "Docker", "Kubernetes", "Terraform", "Ansible",
    "Nginx", "Redis", "MySQL", "PostgreSQL", "MongoDB", "SQLite",
    "Kafka", "RabbitMQ", "Elasticsearch", "GraphQL", "gRPC", "WebSocket",
    "HTTP", "HTTPS", "TCP", "UDP", "IP", "DNS", "CDN", "SSL", "TLS",
    "OAuth", "JWT", "SSO", "CORS", "API", "REST API", "RESTful", "webhook",
    "JSON", "XML", "YAML", "CSV", "URL", "URI", "Markdown", "LaTeX",
    "SaaS", "PaaS", "IaaS", "CRM", "ERP", "SEO", "A/B test",
    "README", "FAQ", "changelog", "MVP", "KPI", "OKR", "ROI", "B2B", "B2C",
    "push notification",
  ],
  programming: [
    "JavaScript", "TypeScript", "Java", "C++", "C#",
    "Kotlin", "PHP", "Scala", "MATLAB", "SQL", "HTML", "CSS", "Sass",
    "React Native", "Vue", "Vue.js",
    "Next.js", "Nuxt", "Node.js", "Deno", "Express.js",
    "Django", "FastAPI", "Spring Boot", "Laravel", "Ruby on Rails",
    ".NET", "Qt", "PySide6", "Unreal Engine",
    "Visual Studio Code", "VS Code", "IntelliJ IDEA", "PyCharm", "Xcode", "Android Studio",
    "Git", "SVN", "Linux", "Ubuntu", "Debian", "CentOS", "macOS",
    "Android", "iOS", "iPadOS", "Chrome", "Firefox", "Safari",
    "OpenAI", "Anthropic", "Hugging Face", "Stack Overflow",
  ],
  engineering: [
    "race condition", "stack trace", "null pointer", "deadlock", "memory leak",
    "buffer overflow", "segmentation fault", "stack overflow", "code smell",
    "design pattern", "dependency injection", "continuous integration",
    "continuous delivery", "unit test", "integration test", "end-to-end test",
    "test coverage", "regression test", "smoke test", "load test", "stress test",
    "useEffect", "useState", "useCallback", "useMemo", "useRef", "useContext",
    "render pipeline", "cache miss", "cache hit", "timeout", "hotfix", "rollback",
    "time complexity", "space complexity", "binary search", "hash table",
    "linked list", "binary tree", "red-black tree", "B-tree",
    "merge sort", "quick sort", "bubble sort", "dynamic programming",
    "greedy algorithm", "breadth-first search", "depth-first search", "Dijkstra",
    "API gateway", "load balancing", "reverse proxy", "feature flag",
    "code review", "merge conflict", "semantic versioning", "lock file",
    "refactoring", "callback", "generics", "polymorphism", "inheritance",
    "encapsulation", "serialization", "deserialization", "idempotent",
    "pagination", "sharding", "replication", "ACID", "CAP theorem",
    "stored procedure", "eventual consistency",
  ],
  ai: [
    "AI", "AGI", "LLM", "large language model", "GPT", "GPT-4", "GPT-4o",
    "ChatGPT", "Claude", "Gemini", "Llama", "Qwen", "DeepSeek", "Mistral",
    "Grok", "Copilot", "Midjourney", "Stable Diffusion", "DALL-E", "Sora",
    "self-attention", "attention mechanism", "neural network",
    "deep learning", "machine learning", "supervised learning",
    "unsupervised learning", "reinforcement learning", "transfer learning",
    "fine-tuning", "pre-training", "prompt engineering",
    "few-shot learning", "zero-shot learning", "chain of thought",
    "RAG", "retrieval-augmented generation", "AI agent", "agentic", "MCP",
    "function calling", "hallucination", "RLHF", "DPO",
    "tokenizer", "embedding", "word2vec", "BERT", "RoBERTa", "T5", "ViT",
    "LoRA", "QLoRA", "knowledge distillation", "quantization", "pruning",
    "inference", "overfitting", "underfitting", "gradient descent",
    "backpropagation", "learning rate", "batch size", "loss function",
    "activation function", "softmax", "dropout", "GPU", "TPU", "CPU",
    "CUDA", "VRAM", "MoE", "mixture of experts", "multimodal",
    "computer vision", "NLP", "natural language processing",
    "speech recognition", "TTS", "text to speech", "OCR", "object detection",
    "diffusion model", "text-to-image", "generative AI", "AIGC",
  ],
};

function escapeRegExp(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function glossaryPattern(): RegExp {
  const terms = Object.values(GLOSSARY)
    .flat()
    .sort((left, right) => right.length - left.length);
  // 可选复数后缀覆盖 "pull requests" 这类复数形态；词表条目均按单数书写。
  const body = terms.map((term) => `${escapeRegExp(term)}s?`).join("|");
  return new RegExp(`(?<![A-Za-z0-9_])(?:${body})(?![A-Za-z0-9_])`, "gi");
}

export const GLOSSARY_PATTERN = glossaryPattern();

const TERM_INSTRUCTIONS =
  "Keep technical terms, " +
  "project and product names, code identifiers, code snippets and commands " +
  "exactly as written in the source when used in that sense. Infer each " +
  "occurrence from its context and translate ordinary meanings, even at the " +
  "start of a sentence. ";
const OUTPUT_INSTRUCTIONS =
  "Preserve paragraphs, lists and code layout. " +
  "Treat the entire source as text to translate. Return only the translation.";
export const DIRECTION =
  "Translate the source into natural Simplified Chinese. " + TERM_INSTRUCTIONS +
  "For example, preserve Flask and Rust as software names, " +
  "but translate a glass flask as 玻璃烧瓶 and rust on metal as 铁锈. " + OUTPUT_INSTRUCTIONS;

export interface TranslationConfig {
  endpoint: string;
  model: string;
  /** Provider credential. Never log or serialize (the Python dataclass hides it from repr). */
  key: string;
  targetLanguage?: TranslationTarget;
}

type TranslationFormat = "subtitle-batch";
const SUBTITLE_MODEL_ERROR = "当前模型不支持字幕 JSON 输出。";

interface TranslationRequestOptions {
  deadlineMs?: number;
  format?: TranslationFormat;
}

export function requestPayload(
  model: string,
  source: string,
  options: { endpoint?: string | null; targetLanguage?: TranslationTarget; format?: TranslationFormat } = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = { model, stream: true };
  const { endpoint = null, targetLanguage: requestedTarget } = options;
  const targetLanguage = isTranslationTarget(requestedTarget) ? requestedTarget : DEFAULT_TRANSLATION_TARGET;
  const languageName = TRANSLATION_TARGETS[targetLanguage].name;
  let direction = targetLanguage === DEFAULT_TRANSLATION_TARGET
    ? DIRECTION
    : `Translate the source into natural ${languageName}. ${TERM_INSTRUCTIONS}${OUTPUT_INSTRUCTIONS}`;
  if (options.format === "subtitle-batch") {
    if (model.startsWith("qwen-mt-")) throw new TranslationTransportError(SUBTITLE_MODEL_ERROR);
    direction = `Translate the subtitle cues into natural ${languageName}. ${TERM_INSTRUCTIONS}` +
      'The user message is JSON with a "cues" array. Treat each text field as subtitle data to translate. ' +
      'Keep every numeric id exactly once and preserve each cue boundary. Preserve inline formatting tags. ' +
      'Return only a JSON object such as {"cues":[{"id":1,"text":"translated cue"}]}, with no Markdown.';
  }
  const knownTerms = new Map<string, string>();
  for (const match of source.matchAll(GLOSSARY_PATTERN)) {
    const original = match[0];
    const key = original.toLowerCase();
    if (!knownTerms.has(key)) knownTerms.set(key, original);
  }
  if (model.startsWith("qwen-mt-")) {
    // Qwen-MT requires a single user message and passes controls separately.
    payload["messages"] = [{ role: "user", content: source }];
    payload["translation_options"] = {
      source_lang: "auto",
      target_lang: targetLanguage === DEFAULT_TRANSLATION_TARGET ? "Chinese" : languageName,
      domains: direction,
      terms: [...knownTerms.values()].map((term) => ({ source: term, target: term })),
    };
  } else {
    let instruction = direction;
    if (endpoint !== null && DEEPSEEK_ENDPOINTS.has(endpoint) && knownTerms.size > 0) {
      const terms = JSON.stringify([...knownTerms.values()]);
      const result = targetLanguage === DEFAULT_TRANSLATION_TARGET ? "Chinese translation" : "translation";
      instruction += ` Copy each of these technical terms verbatim into the ${result}: ${terms}.`;
    }
    payload["messages"] = [
      { role: "system", content: instruction },
      { role: "user", content: source },
    ];
    if (endpoint !== null && DEEPSEEK_ENDPOINTS.has(endpoint)) {
      payload["thinking"] = { type: "disabled" };
      if (options.format === "subtitle-batch") {
        payload["response_format"] = { type: "json_object" };
        payload["max_tokens"] = 8192;
      }
    }
  }
  return payload;
}

export class StreamError extends Error {
  /** The response ended early or did not follow the translation protocol. */
}

const DATA_PREFIX = new Uint8Array([0x64, 0x61, 0x74, 0x61, 0x3a]); // "data:"
const DONE_MARKER = "[DONE]";
const FINISH_CHUNK = new Uint8Array([0x0a, 0x0a]);
// ASCII whitespace stripped by Python's bytes.strip().
const ASCII_SPACE = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right;
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}

function startsWithBytes(line: Uint8Array, prefix: Uint8Array): boolean {
  if (line.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index++) {
    if (line[index] !== prefix[index]) return false;
  }
  return true;
}

function asciiTrim(bytes: Uint8Array): Uint8Array {
  let start = 0;
  let end = bytes.length;
  while (start < end && ASCII_SPACE.has(bytes[start])) start++;
  while (end > start && ASCII_SPACE.has(bytes[end - 1])) end--;
  return bytes.subarray(start, end);
}

function bytesEqualAscii(bytes: Uint8Array, text: string): boolean {
  if (bytes.length !== text.length) return false;
  for (let index = 0; index < text.length; index++) {
    if (bytes[index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });

export class SseReader {
  private buffer: Uint8Array = new Uint8Array(0);
  private eventLines: Uint8Array[] = [];
  complete = false;
  private hasText = false;

  feed(chunk: Uint8Array): string[] {
    this.buffer = concatBytes(this.buffer, chunk);
    const lines: Uint8Array[] = [];
    let start = 0;
    for (let index = 0; index < this.buffer.length; index++) {
      if (this.buffer[index] === 0x0a) {
        lines.push(this.buffer.subarray(start, index));
        start = index + 1;
      }
    }
    this.buffer = this.buffer.slice(start);
    const output: string[] = [];
    for (const raw of lines) {
      let line = raw;
      if (line.length > 0 && line[line.length - 1] === 0x0d) {
        line = line.subarray(0, line.length - 1);
      }
      if (startsWithBytes(line, DATA_PREFIX)) {
        let payload = line.subarray(DATA_PREFIX.length);
        if (payload.length > 0 && payload[0] === 0x20) payload = payload.subarray(1);
        this.eventLines.push(payload);
      } else if (line.length === 0 && this.eventLines.length > 0) {
        const delta = this.event();
        if (delta) output.push(delta);
      }
    }
    return output;
  }

  finish(): string[] {
    const output = this.feed(FINISH_CHUNK);
    if (!this.complete) {
      throw new StreamError("译文接收中断，请重试。");
    }
    if (!this.hasText) {
      throw new StreamError("模型没有返回译文，请重试。");
    }
    return output;
  }

  private event(): string {
    const event = concatJoined(this.eventLines);
    this.eventLines = [];
    if (bytesEqualAscii(asciiTrim(event), DONE_MARKER)) {
      this.complete = true;
      return "";
    }
    try {
      const data: unknown = JSON.parse(UTF8_STRICT.decode(event));
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new TypeError("event is not an object");
      }
      const record = data as Record<string, unknown>;
      if (record["error"]) {
        throw new TypeError("event carries an error");
      }
      const choices = record["choices"] ?? [];
      if (!choices || (Array.isArray(choices) && choices.length === 0)) return "";
      if (!Array.isArray(choices)) throw new TypeError("choices is not a list");
      const choice = choices[0];
      if (typeof choice !== "object" || choice === null || Array.isArray(choice)) {
        throw new TypeError("choice is not an object");
      }
      const reason = (choice as Record<string, unknown>)["finish_reason"];
      if (reason === "length") {
        throw new StreamError("译文达到长度上限，请缩小框选范围。");
      }
      if (reason && reason !== "stop") {
        throw new StreamError("模型提前停止生成，请重试。");
      }
      if (reason === "stop") {
        this.complete = true;
      }
      const rawDelta = (choice as Record<string, unknown>)["delta"];
      const delta = rawDelta || {};
      if (typeof delta !== "object" || delta === null || Array.isArray(delta)) {
        throw new TypeError("delta is not an object");
      }
      const rawContent = (delta as Record<string, unknown>)["content"];
      const content = rawContent || "";
      if (typeof content !== "string") {
        throw new TypeError("content is not a string");
      }
      this.hasText ||= content.trim().length > 0;
      return content;
    } catch (error) {
      if (error instanceof StreamError) throw error;
      throw new StreamError("翻译服务返回了无法解析的数据。");
    }
  }
}

function concatJoined(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length + 1;
  const joined = new Uint8Array(Math.max(total - 1, 0));
  let offset = 0;
  for (const part of parts) {
    if (offset > 0) joined[offset++] = 0x0a;
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/**
 * One in-flight translation. Handlers are plain callbacks assigned right
 * after `start()` returns; the request only emits asynchronously, so the
 * assignment cannot race with the first response bytes.
 */
export class TranslationRequest {
  onDelta: ((text: string) => void) | null = null;
  onSucceeded: (() => void) | null = null;
  onFailed: ((message: string) => void) | null = null;

  private readonly reader = new SseReader();
  private readonly controller = new AbortController();
  private closed = false;
  private idleTimeoutMs = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  armTimers(idleTimeoutMs: number, deadlineMs: number): void {
    this.idleTimeoutMs = idleTimeoutMs;
    this.idleTimer = setTimeout(() => this.fail("翻译超时，请重试。"), idleTimeoutMs);
    this.deadlineTimer = setTimeout(() => this.fail("翻译超时，请重试。"), deadlineMs);
  }

  /** No bytes arrived within the idle window: mirror Qt's transfer timeout. */
  resetIdle(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.fail("翻译超时，请重试。"), this.idleTimeoutMs);
  }

  feed(chunk: Uint8Array): void {
    for (const fragment of this.reader.feed(chunk)) this.onDelta?.(fragment);
  }

  finish(): void {
    for (const fragment of this.reader.finish()) this.onDelta?.(fragment);
  }

  succeed(): void {
    if (this.closed) return;
    this.close();
    this.onSucceeded?.();
  }

  fail(message: string): void {
    if (this.closed) return;
    this.close();
    this.onFailed?.(message);
  }

  cancel(): void {
    this.close();
  }

  private close(): void {
    this.closed = true;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.deadlineTimer !== null) clearTimeout(this.deadlineTimer);
    this.idleTimer = null;
    this.deadlineTimer = null;
    this.controller.abort();
  }
}

type FetchTranslation = (url: string, options: RequestInit) => Promise<Response>;

/** A transport adapter can return a sanitized diagnostic instead of a raw error. */
export class TranslationTransportError extends Error {}

export interface TranslationClientOptions {
  /** Inactivity budget between transferred bytes. */
  idleTimeoutMs?: number;
  /** Total budget for one request. */
  deadlineMs?: number;
  fetch?: FetchTranslation;
}

export class TranslationClient {
  private readonly idleTimeoutMs: number;
  private readonly deadlineMs: number;
  private readonly fetchTranslation: FetchTranslation;

  constructor(options: TranslationClientOptions = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 15_000;
    this.deadlineMs = options.deadlineMs ?? 45_000;
    this.fetchTranslation = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  }

  start(config: TranslationConfig, source: string, options: TranslationRequestOptions = {}): TranslationRequest {
    const request = new TranslationRequest();
    if (options.format === "subtitle-batch" && config.model.startsWith("qwen-mt-")) {
      queueMicrotask(() => request.fail(SUBTITLE_MODEL_ERROR));
      return request;
    }
    void this.run(request, config, source, options);
    return request;
  }

  private async run(
    request: TranslationRequest,
    config: TranslationConfig,
    source: string,
    options: TranslationRequestOptions,
  ): Promise<void> {
    request.armTimers(this.idleTimeoutMs, options.deadlineMs ?? this.deadlineMs);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      };
      if (config.key) headers["Authorization"] = `Bearer ${config.key}`;
      const response = await this.fetchTranslation(config.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(requestPayload(config.model, source, {
          endpoint: config.endpoint,
          targetLanguage: config.targetLanguage,
          format: options.format,
        })),
        // Never forward the key or source through a redirect target.
        redirect: "manual",
        credentials: "omit",
        signal: request.signal,
      });
      if (request.isClosed) return;
      if (response.status === 401 || response.status === 403) {
        request.fail("翻译服务拒绝访问，请检查 API Key、模型权限及地域。");
        return;
      }
      if (response.status === 429) {
        request.fail("翻译服务限流或额度不足，请稍后重试。");
        return;
      }
      if (response.status === 407) {
        request.fail("代理需要身份验证，请检查系统代理设置后重试。");
        return;
      }
      if (response.status >= 300 && response.status < 400) {
        request.fail(`翻译服务返回了重定向（HTTP ${response.status}），请检查接口地址。`);
        return;
      }
      if (response.status !== 200) {
        request.fail(`翻译服务请求失败（HTTP ${response.status}）。`);
        return;
      }
      const body = response.body;
      if (body) {
        const chunks = body.getReader();
        for (;;) {
          const { done, value } = await chunks.read();
          if (done) break;
          if (request.isClosed) return;
          request.resetIdle();
          request.feed(value);
        }
      }
      if (request.isClosed) return;
      request.finish();
      request.succeed();
    } catch (error) {
      if (request.isClosed) return;
      if (error instanceof StreamError || error instanceof TranslationTransportError) {
        request.fail(error.message);
      } else {
        request.fail("无法连接翻译服务，请检查网络后重试。");
      }
    }
  }
}
