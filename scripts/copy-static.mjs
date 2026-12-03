// Copy static renderer assets (HTML/CSS) next to the compiled renderer scripts.
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(project, "src", "renderer");
const target = join(project, "out", "renderer");

function walk(directory) {
  for (const name of readdirSync(directory)) {
    const entry = join(directory, name);
    if (statSync(entry).isDirectory()) {
      walk(entry);
    } else if (/\.(html|css)$/.test(name)) {
      const destination = join(target, relative(source, entry));
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(entry, destination);
    }
  }
}

walk(source);
