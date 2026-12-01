import { copyFileSync } from "node:fs";

const source = new URL("../src/browser/", import.meta.url);
const target = new URL("../dist/browser-extension/", import.meta.url);

copyFileSync(new URL("manifest.json", source), new URL("manifest.json", target));
for (const file of ["options.html", "options.css"]) {
  copyFileSync(new URL(file, source), new URL(`browser/${file}`, target));
}
