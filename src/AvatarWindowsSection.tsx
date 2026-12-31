// Avatar Windows settings section — the hub for spawning and managing
// multiple VRM model windows. Lives on the General tab (order 40) so it is
// visible as soon as the Settings window opens.
//
// Each open window is listed with a per-window model selector:
//   ""            -> follow the active model selected in the Model tab
//   "<model id>" -> pinned to that model (only that window swaps)

import { useEffect, useState, type ChangeEvent } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import { makeLibraryApi, type ModelMeta } from "./backend";
import { callWithRetry } from "./retry";
import { tauriInvoke, tauriListen } from "./vendor/tauri-events";
import { avatarIndex } from "./window-role";

type AvatarWindowInfo = {
  label: string;
  modelId: string | null;
};

function windowNumber(label: string): string {
  const n = avatarIndex(label);
  return n === null ? label : String(n);
}

export function AvatarWindowsSection({ ctx }: { ctx: PluginContext }) {
  const { SectionCard, Button, Select } = ctx.ui;
  const api = makeLibraryApi(ctx);
  const [models, setModels] = useState<ModelMeta[]>([]);
  const [activeId, setActiveId] = useState<string>("builtin:demo");
  const [windows, setWindows] = useState<AvatarWindowInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshWindows = async () => {
    try {
      const list = await tauriInvoke<AvatarWindowInfo[]>("avatar_window_list");
      setWindows(Array.isArray(list) ? list : []);
    } catch (e) {
      console.error("avatar_window_list failed", e);
    }
  };

  const refreshModels = async () => {
    try {
      const list = await callWithRetry(
        () => api.listModels(),
        ctx.log,
        "vrm.list_models",
      );
      setModels(list);
      const active = await callWithRetry(
        () => api.getActiveModel(),
        ctx.log,
        "vrm.get_active_model",
      );
      if (active) setActiveId(active);
    } catch (e) {
      console.error("vrm model list failed", e);
    }
  };

  useEffect(() => {
    void refreshWindows();
    void refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void tauriListen("avatar-windows-changed", () => {
      void refreshWindows();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onWake = () => {
      if (!document.hidden) {
        void refreshWindows();
        void refreshModels();
      }
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, []);

  const spawn = async () => {
    setBusy(true);
    setError(null);
    try {
      await tauriInvoke<string>("avatar_window_spawn", { model_id: null });
      await refreshWindows();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setWindowModel = async (label: string, value: string) => {
    setError(null);
    try {
      await tauriInvoke("avatar_window_set_model", {
        label,
        model_id: value ? value : null,
      });
      await refreshWindows();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const focusWindow = async (label: string) => {
    setError(null);
    try {
      await tauriInvoke("avatar_window_focus", { label });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const closeWindow = async (label: string) => {
    setError(null);
    try {
      await tauriInvoke("avatar_window_close", { label });
      await refreshWindows();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const activeModel = models.find((m) => m.id === activeId);
  const activeName = activeModel?.name ?? activeId;

  return (
    <SectionCard
      title="Avatar Windows"
      badge={`${windows.length} open`}
      action={
        <Button
          variant="primary"
          onClick={() => void spawn()}
          disabled={busy}
          style={{ padding: "5px 12px", fontSize: 11 }}
        >
          {busy ? "Opening…" : "New VRM Window"}
        </Button>
      }
    >
      {error && <div className="error-banner">{error}</div>}
      {windows.length === 0 ? (
        <div
          style={{
            fontSize: 12,
            color: "var(--text-secondary, #9aa3b2)",
            padding: "6px 0",
          }}
        >
          No VRM windows open. Click “New VRM Window” to show a model on your
          desktop.
        </div>
      ) : (
        windows.map((w) => (
          <div
            key={w.label}
            className="item-row"
            style={{ flexWrap: "wrap", gap: 8 }}
          >
            <div style={{ minWidth: 110, flex: 1 }}>
              <div className="item-title">Window {windowNumber(w.label)}</div>
              <div className="item-meta">
                {w.modelId ? "Pinned model" : `Following active: ${activeName}`}
              </div>
            </div>
            <div style={{ flex: "1 1 180px", minWidth: 160 }}>
              <Select
                value={w.modelId ?? ""}
                onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                  void setWindowModel(w.label, e.target.value)
                }
              >
                <option value="">Follow active ({activeName})</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <Button
                variant="secondary"
                onClick={() => void focusWindow(w.label)}
                style={{ padding: "5px 10px", fontSize: 11 }}
              >
                Focus
              </Button>
              <Button
                variant="danger"
                onClick={() => void closeWindow(w.label)}
                style={{ padding: "5px 10px", fontSize: 11 }}
              >
                Close
              </Button>
            </div>
          </div>
        ))
      )}
    </SectionCard>
  );
}
