import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const platform: 'mac' | 'win' = /Mac|iPhone|iPad/.test(navigator.platform) ? 'mac' : 'win';
export const mod = platform === 'mac' ? '⌘' : 'Ctrl+';

/** Subscribes to an event the Rust shell emits; returns the unsubscribe function. */
export function on<T = unknown>(event: string, handler: (payload: T) => void) {
  let live = true;
  const stop = listen<T>(event, (e) => {
    if (live) handler(e.payload);
  });
  return () => {
    live = false;
    void stop.then((f) => f());
  };
}
export const hideWindow = () => invoke('window_hide');
export const quitApp = () => invoke('app_quit');
export const trayStatus = (labels: Record<string, string>, status: string, running: boolean) =>
  invoke('tray_status', { labels, status, running }).catch(() => {});
export function onFocusChange(handler: (focused: boolean) => void) {
  const stop = getCurrentWindow().onFocusChanged(({ payload }) => handler(payload));
  return () => void stop.then((f) => f());
}
/** Copies through the WebView clipboard, which both WKWebView and WebView2 allow after a click. */
export const copyText = (text: string) => navigator.clipboard.writeText(text);
