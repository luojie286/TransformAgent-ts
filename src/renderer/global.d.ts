/** Renderer-side typing for the preload bridge. */

interface Bridge {
  send(channel: string, payload?: unknown): void;
  on(channel: string, listener: (payload: never) => void): void;
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

interface Window {
  bridge: Bridge;
}

declare var window: Window;
