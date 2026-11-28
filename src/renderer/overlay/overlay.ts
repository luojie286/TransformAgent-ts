/**
 * Selection overlay: the frozen screenshot under a dark veil, with the drag
 * selection shown at full brightness (mirrors SelectionOverlay.paintEvent in
 * the Python reference). Sends the selection in window-relative DIPs.
 */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const canvas = document.getElementById("canvas") as HTMLCanvasElement;
const context = canvas.getContext("2d") as CanvasRenderingContext2D;

let snapshot: ImageBitmap | null = null;
let start: { x: number; y: number } | null = null;
let end: { x: number; y: number } | null = null;

function selection(): Rect | null {
  if (!start || !end) return null;
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const width = Math.abs(start.x - end.x);
  const height = Math.abs(start.y - end.y);
  return { x, y, width, height };
}

function draw(): void {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  if (snapshot) {
    context.drawImage(snapshot, 0, 0, canvas.width, canvas.height);
  }
  context.fillStyle = "rgba(9, 15, 26, 0.45)";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const rect = selection();
  if (rect && rect.width > 0 && rect.height > 0) {
    context.save();
    context.beginPath();
    context.rect(rect.x, rect.y, rect.width, rect.height);
    context.clip();
    if (snapshot) {
      context.drawImage(snapshot, 0, 0, canvas.width, canvas.height);
    }
    context.restore();
    context.strokeStyle = "#77b8ff";
    context.lineWidth = 2;
    context.strokeRect(rect.x + 1, rect.y + 1, rect.width - 2, rect.height - 2);
  }
}

function point(event: MouseEvent): { x: number; y: number } {
  return { x: event.clientX, y: event.clientY };
}

window.addEventListener("mousedown", (event) => {
  if (event.button === 2) {
    window.bridge.send("overlay:cancel");
  } else if (event.button === 0) {
    start = end = point(event);
    draw();
  }
});

window.addEventListener("mousemove", (event) => {
  if (start) {
    end = point(event);
    draw();
  }
});

window.addEventListener("mouseup", (event) => {
  if (event.button === 0 && start) {
    end = point(event);
    const rect = selection();
    if (rect && rect.width >= 8 && rect.height >= 8) {
      window.bridge.send("overlay:selected", rect);
    } else {
      start = end = null;
      draw();
    }
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    window.bridge.send("overlay:cancel");
  }
});

window.addEventListener("resize", draw);
window.addEventListener("contextmenu", (event) => event.preventDefault());

window.bridge.on(
  "overlay:init",
  (payload: { width: number; height: number; pixels: Uint8Array }) => {
    const rgba = new Uint8ClampedArray(payload.pixels.length);
    for (let index = 0; index < payload.pixels.length; index += 4) {
      rgba[index] = payload.pixels[index + 2];
      rgba[index + 1] = payload.pixels[index + 1];
      rgba[index + 2] = payload.pixels[index];
      rgba[index + 3] = payload.pixels[index + 3];
    }
    const imageData = new ImageData(rgba, payload.width, payload.height);
    createImageBitmap(imageData).then((bitmap) => {
      snapshot = bitmap;
      draw();
    });
  },
);

draw();

export {};
