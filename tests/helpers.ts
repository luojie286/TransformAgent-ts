// Shared helpers for integration tests: a local SSE endpoint and request runner.
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import type { TranslationClient } from "../src/core/translation.js";

export interface RecordedCall {
  path: string;
  authorization: string | undefined;
  payload: unknown;
}

const openServers = new Set<Server>();

export function sseDelta(text: string): Uint8Array {
  const payload = JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

export function sseDone(): Uint8Array {
  return new TextEncoder().encode("data: [DONE]\n\n");
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function httpEndpoint(
  respond: (response: ServerResponse) => void | Promise<void>,
): Promise<{ endpoint: string; calls: RecordedCall[] }> {
  const calls: RecordedCall[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    response.on("error", () => {
      // The client may abort mid-response (tests exercise timeouts).
    });
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      calls.push({
        path: request.url ?? "",
        authorization: request.headers.authorization,
        payload: JSON.parse(Buffer.concat(chunks).toString("utf-8")),
      });
      Promise.resolve(respond(response)).catch(() => {
        // Broken pipe after the client gave up; Python swallows the same.
      });
    });
  });
  openServers.add(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { endpoint: `http://127.0.0.1:${port}/v1/chat/completions`, calls };
}

export async function closeHttpEndpoints(): Promise<void> {
  await Promise.all(
    [...openServers].map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          // Tests leave hanging requests open on purpose (cancel/timeout).
          server.closeAllConnections();
        }),
    ),
  );
  openServers.clear();
}

export async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) return;
    await sleep(5);
  }
}

export interface RequestOutcome {
  fragments: string[];
  outcome: string;
}

export async function runRequest(
  client: TranslationClient,
  endpoint: string,
  source = "This pull request fixes a race condition in React.",
): Promise<RequestOutcome> {
  const fragments: string[] = [];
  const outcomes: string[] = [];
  const request = client.start({ endpoint, model: "qwen-mt-flash", key: "synthetic-key" }, source);
  request.onDelta = (text) => fragments.push(text);
  request.onSucceeded = () => outcomes.push("success");
  request.onFailed = (message) => outcomes.push(message);
  await waitUntil(() => outcomes.length > 0, 2500);
  expect(outcomes).toHaveLength(1);
  return { fragments, outcome: outcomes[0] };
}
