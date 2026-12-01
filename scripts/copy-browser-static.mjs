import { copyFileSync, existsSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

const project = realpathSync(new URL("../", import.meta.url));
const source = join(project, "src", "browser");
const dist = join(project, "dist");
const target = join(dist, "browser-extension");

if (process.argv[2] === "--clean") {
  // Keep recursive deletion inside this checkout even if dist was replaced
  // with a symlink or Windows junction.
  for (const directory of [dist, target]) {
    if (existsSync(directory) && realpathSync(directory) !== directory) {
      throw new Error(`Unexpected browser build directory: ${directory}`);
    }
  }
  rmSync(target, { recursive: true, force: true });
} else {
  copyFileSync(join(source, "manifest.json"), join(target, "manifest.json"));
  for (const file of ["options.html", "options.css"]) {
    copyFileSync(join(source, file), join(target, "browser", file));
  }
}
