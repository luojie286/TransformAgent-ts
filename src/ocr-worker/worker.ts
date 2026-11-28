/** Worker thread side: owns the Recognizer and answers queued jobs. */

import { parentPort, workerData } from "node:worker_threads";
import { MissingModelError, Recognizer } from "../core/ocr.js";

const modelDirectory = (workerData as { modelDirectory: string }).modelDirectory;
let recognizer: Recognizer | null = null;

function getRecognizer(): Recognizer {
  if (!recognizer) recognizer = new Recognizer(modelDirectory);
  return recognizer;
}

async function initialize(): Promise<void> {
  try {
    await getRecognizer().warm();
  } catch {
    // A selection will try again and display a useful error.
    recognizer = null;
  }
}

void initialize();

parentPort?.on("message", (job: { requestId: number; image: Uint8Array }) => {
  void (async () => {
    try {
      const text = await getRecognizer().recognize(job.image);
      parentPort?.postMessage({ requestId: job.requestId, text, error: "" });
    } catch (error) {
      if (error instanceof MissingModelError) {
        parentPort?.postMessage({ requestId: job.requestId, text: "", error: error.message });
      } else {
        recognizer = null;
        parentPort?.postMessage({
          requestId: job.requestId,
          text: "",
          error: "本地 OCR 处理失败，请重试。",
        });
      }
    }
  })();
});
