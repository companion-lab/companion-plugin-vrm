// Thin typed wrapper around the host's window-sitting commands.
//
// The Rust implementation lives in app/src-tauri/src/window_sitting and owns
// the foreign-window polling/follower thread. The plugin settings UI only
// lists targets and asks the host to attach/detach the primary avatar window.

import { tauriInvoke } from "./vendor/tauri-events";

/** One foreign application window the avatar can sit on. */
export type SitTarget = {
  id: string;
  appName: string;
  /** May be empty on macOS without Screen Recording permission. */
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
};

/** Current host window-sitting state. */
export type SittingStatus = {
  attached: boolean;
  target: SitTarget | null;
  offsetX: number;
  offsetY: number;
  mode?: "seat" | "feet" | string;
  /** False on sessions that cannot enumerate foreign windows (native Wayland). */
  supported: boolean;
};

/** Payload of the host `window-sitting-changed` event. */
export type SittingEvent = {
  status: SittingStatus;
  reason: string | null;
};

export function listSitTargets(): Promise<SitTarget[]> {
  return tauriInvoke<SitTarget[]>("window_sit_list");
}

export function attachToWindow(
  targetId: string,
  offset?: { x?: number; y?: number },
): Promise<SittingStatus> {
  return tauriInvoke<SittingStatus>("window_sit_attach", {
    target_id: targetId,
    offset_x: offset?.x ?? null,
    offset_y: offset?.y ?? null,
  });
}

export function detachFromWindow(): Promise<SittingStatus> {
  return tauriInvoke<SittingStatus>("window_sit_detach");
}

export function sittingStatus(): Promise<SittingStatus> {
  return tauriInvoke<SittingStatus>("window_sit_status");
}
