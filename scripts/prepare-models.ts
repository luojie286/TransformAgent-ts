// Stage known OCR weights for local use and the Windows distribution.
// Ported from the Python reference (scripts/prepare_models.py).
//
// Usage: node scripts/prepare-models.ts

import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5";
const MODELS: Record<string, string> = {
  "det/ch_PP-OCRv5_det_mobile.onnx":
    "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae",
  "rec/ch_PP-OCRv5_rec_mobile.onnx":
    "5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5",
};

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function main(): Promise<void> {
  const directory = join(dirname(dirname(fileURLToPath(import.meta.url))), "models");
  await mkdir(directory, { recursive: true });
  for (const [asset, digest] of Object.entries(MODELS)) {
    const target = join(directory, basename(asset));
    if (existsSync(target) && (await sha256(target)) === digest) {
      console.log(`Verified ${basename(target)}`);
      continue;
    }
    const downloaded = `${target}.download`;
    try {
      const response = await fetch(`${BASE}/${asset}`);
      if (!response.ok || !response.body) {
        throw new Error(`下载 ${basename(target)} 失败（HTTP ${response.status}）。`);
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(downloaded));
      if ((await sha256(downloaded)) !== digest) {
        throw new Error(`Checksum mismatch for ${basename(target)}`);
      }
      await rename(downloaded, target);
    } finally {
      await unlink(downloaded).catch(() => {});
    }
    console.log(`Prepared ${basename(target)}`);
  }
}

await main();
