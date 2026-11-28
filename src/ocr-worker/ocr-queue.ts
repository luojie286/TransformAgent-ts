/**
 * OCR runs on one worker thread so the UI never blocks on native inference,
 * warmed once at startup like the Python reference (OcrWorker/worker thread).
 */

import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

export interface OcrResult {
  requestId: number;
  text: string;
  error: string;
}

export class OcrQueue {
  private readonly worker: Worker;
  private inFlight = 0;
  onResult: ((result: OcrResult) => void) | null = null;

  constructor(modelDirectory: string) {
    this.worker = new Worker(fileURLToPath(new URL("./worker.js", import.meta.url)), {
      workerData: { modelDirectory },
    });
    this.worker.on("message", (result: OcrResult) => this.onResult?.(result));
    this.worker.on("error", () => {
      this.onResult?.({
        requestId: this.inFlight,
        text: "",
        error: "本地 OCR 处理失败，请重试。",
      });
    });
  }

  submit(requestId: number, image: Uint8Array): void {
    this.inFlight = requestId;
    this.worker.postMessage({ requestId, image });
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }
}
