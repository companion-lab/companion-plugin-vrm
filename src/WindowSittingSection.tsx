// Window Sitting settings section.
//
// The native follower already lives in the host Rust crate; this UI only
// lists foreign windows and invokes the existing window_sit_* commands.
// Sitting is intentionally bound to the primary avatar window (avatar-1),
// matching App.tsx drag-to-stick and the host's primary-window helpers.

import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import { tauriInvoke, tauriListen } from "./vendor/tauri-events";
import {
  attachToWindow,
  detachFromWindow,
  listSitTargets,
  sittingStatus,
  type SittingEvent,
  type SittingStatus,
  type SitTarget,
} from "./window-sitting";
import { formatTargetLabel, selectTargetOptions } from "./window-targets";

type AvatarWindowInfo = {
  label: string;
  modelId: string | null;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function WindowSittingSection({ ctx }: { ctx: PluginContext }) {
  const { SectionCard, Button, Select } = ctx.ui;
  const [windows, setWindows] = useState<AvatarWindowInfo[]>([]);
  const [targets, setTargets] = useState<SitTarget[]>([]);
  const [status, setStatus] = useState<SittingStatus | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The web bridge intentionally does not proxy window_sit_*; this feature is
  // native desktop window tracking, not a browser-page API.
  const isDesktopRuntime =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const hasAvatarWindow = windows.length > 0;
  const options = useMemo(
    () => selectTargetOptions(targets, status, showAll),
    [targets, status, showAll],
  );
  const selectedValue = options.some((target) => target.id === selectedId)
    ? selectedId
    : (options[0]?.id ?? "");

  const refreshAll = async () => {
    setError(null);
    if (!isDesktopRuntime) {
      setWindows([]);
      setTargets([]);
      setBusy(false);
      return;
    }
    try {
      const list = await tauriInvoke<AvatarWindowInfo[]>("avatar_window_list");
      const nextWindows = Array.isArray(list) ? list : [];
      setWindows(nextWindows);

      let nextStatus: SittingStatus | null = null;
      try {
        nextStatus = await sittingStatus();
        setStatus(nextStatus);
      } catch (statusError) {
        // Older hosts or a transient IPC failure should not block the target
        // list when the list command itself is available.
        console.warn("window_sit_status failed", statusError);
      }

      if (nextWindows.length === 0 || nextStatus?.supported === false) {
        setTargets([]);
        return;
      }

      try {
        const nextTargets = await listSitTargets();
        setTargets(Array.isArray(nextTargets) ? nextTargets : []);
      } catch (listError) {
        setError(errorMessage(listError));
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refreshAll();
    // Mount-only: the section lives for the lifetime of the settings page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    void tauriListen<SittingEvent>("window-sitting-changed", (event) => {
      if (disposed) return;
      setStatus(event.status);
      if (event.status.attached) {
        void listSitTargets()
          .then((nextTargets) => {
            if (!disposed) setTargets(nextTargets);
          })
          .catch(() => {});
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onWake = () => {
      if (!document.hidden) void refreshAll();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openAvatarWindow = async () => {
    setBusy(true);
    setError(null);
    try {
      await tauriInvoke<string>("avatar_window_spawn", { model_id: null });
      await refreshAll();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    await refreshAll();
  };

  const attach = async () => {
    if (!selectedValue) return;
    setBusy(true);
    setError(null);
    try {
      const nextStatus = await attachToWindow(selectedValue);
      setStatus(nextStatus);
      const nextTargets = await listSitTargets().catch(() => []);
      setTargets(Array.isArray(nextTargets) ? nextTargets : []);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const detach = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await detachFromWindow());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title="Window Sitting"
      badge={
        status?.attached
          ? status.mode === "feet"
            ? "Feet perch"
            : "Seated"
          : hasAvatarWindow
            ? "Browser target"
            : "No VRM window"
      }
      action={
        <Button
          variant="secondary"
          onClick={() => void refresh()}
          disabled={busy || !hasAvatarWindow}
          style={{ padding: "5px 12px", fontSize: 11 }}
        >
          {busy ? "Refreshing…" : "Refresh"}
        </Button>
      }
    >
      <div
        style={{
          fontSize: 12,
          lineHeight: 1.45,
          color: "var(--text-secondary, #9aa3b2)",
          margin: "2px 0 8px",
        }}
      >
        Perch the first VRM window on a browser or another application window.
        The avatar follows the OS window as it moves or resizes; this tracks the
        window itself, not browser tabs or page content.
      </div>

      {error && <div className="error-banner">{error}</div>}

      {!isDesktopRuntime ? (
        <div
          style={{
            fontSize: 12,
            lineHeight: 1.45,
            color: "var(--text-secondary, #9aa3b2)",
            padding: "6px 0",
          }}
        >
          Window Sitting controls native desktop windows and requires the
          Companion desktop app. Browser/web-bridge pages cannot enumerate or
          move OS windows.
        </div>
      ) : status?.supported === false ? (
        <div className="error-banner">
          Window sitting is unavailable on this display server. Native Wayland
          cannot enumerate or move other applications&apos; windows; use macOS,
          Windows, X11, or XWayland.
        </div>
      ) : !hasAvatarWindow ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            padding: "6px 0",
          }}
        >
          <span
            style={{
              fontSize: 12,
              color: "var(--text-secondary, #9aa3b2)",
            }}
          >
            Open a VRM window first, then choose the browser window it should
            sit on.
          </span>
          <Button
            variant="primary"
            onClick={() => void openAvatarWindow()}
            disabled={busy}
            style={{ padding: "5px 12px", fontSize: 11 }}
          >
            {busy ? "Opening…" : "Open VRM Window"}
          </Button>
        </div>
      ) : (
        <>
          {status?.attached && status.target && (
            <div
              className="item-row"
              style={{
                alignItems: "flex-start",
                padding: "6px 8px",
                marginBottom: 8,
                borderRadius: 8,
                background:
                  "color-mix(in srgb, var(--accent, #6ea8fe) 12%, transparent)",
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="item-title">
                  Sitting on {formatTargetLabel(status.target)}
                </div>
                <div className="item-meta">
                  {status.mode === "feet"
                    ? "Standing feet perch."
                    : "Seated edge pose."}{" "}
                  Window 1 follows this target. Drag the avatar to fine-tune the
                  seat; closing the target restores its previous position.
                </div>
              </div>
            </div>
          )}

          <div className="item-row" style={{ flexWrap: "wrap", gap: 8 }}>
            <div style={{ flex: "1 1 240px", minWidth: 200 }}>
              <Select
                value={selectedValue}
                onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                  setSelectedId(event.target.value)
                }
                disabled={busy || options.length === 0}
              >
                {options.length === 0 ? (
                  <option value="">No matching windows</option>
                ) : (
                  options.map((target) => (
                    <option key={target.id} value={target.id}>
                      {formatTargetLabel(target)}
                    </option>
                  ))
                )}
              </Select>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <Button
                variant="primary"
                onClick={() => void attach()}
                disabled={busy || !selectedValue}
                style={{ padding: "5px 10px", fontSize: 11 }}
              >
                {status?.attached ? "Update Seat" : "Attach"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void detach()}
                disabled={busy || !status?.attached}
                style={{ padding: "5px 10px", fontSize: 11 }}
              >
                Detach
              </Button>
            </div>
          </div>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--text-secondary, #9aa3b2)",
              marginTop: 8,
              cursor: "pointer",
              userSelect: "none",
            }}
          >
            <input
              type="checkbox"
              checked={showAll}
              onChange={(event) => setShowAll(event.target.checked)}
            />
            Show all windows
          </label>

          {!showAll && options.length === 0 && (
            <div
              className="item-meta"
              style={{ marginTop: 6, lineHeight: 1.45 }}
            >
              No browser windows found. Open a browser window, click Refresh, or
              turn on “Show all windows”.
            </div>
          )}

          <div
            className="item-meta"
            style={{ marginTop: 8, lineHeight: 1.45 }}
          >
            macOS may hide window titles without Screen Recording permission;
            app name, bounds, and attachment still work. Only the primary VRM
            window (Window 1) is moved.
          </div>
        </>
      )}
    </SectionCard>
  );
}
