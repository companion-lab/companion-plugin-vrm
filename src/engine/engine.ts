// The live avatar engine, moved out of the host's App.tsx now that it belongs
// to the vrm plugin. The main window's AvatarCanvas widget mounts the canvas
// and calls startAvatarEngine; everything the host's bus exposes (ctx.avatar
// control surface, click-through pixel probes) is answered by the handlers
// installed here via ctx.avatar.provide.
//
// Runs ONLY in the main window (the backdrop widget only exists there); in
// the settings window the bus stays at no-ops, same as before.

import { Vector3 } from "three";
import { VRMUtils } from "@pixiv/three-vrm";
import type { PluginContext } from "@companion-lab/plugin";
import { createScene, frameLoop, type SceneHandle } from "./scene";
import { loadVRM, type VRMHandle } from "./loader";
import { ExpressionController } from "./expression/controller";
import {
  clearCustomEmotions,
  listEmotionNames,
  registerCustomEmotion,
} from "./expression/registry";
import { LipSyncController } from "./lipsync/controller";
import {
  captureGroundReference,
  idleAnimation,
  postIdleAnimation,
  resetIdleState,
  setIdleClip,
  setMotionOverride,
} from "./idle/animation";
import { MotionController } from "./idle/motion";
import {
  clearCustomMotions,
  listMotionNames,
  registerCustom,
} from "./idle/registry";
import { loadVrma, parseVrmaAnimation } from "./idle/vrma-loader";
import { base64ToArrayBuffer, arrayBufferToBase64 } from "./base64";
import { IdleMixer, loadIdleMixer } from "./idle/idle-mixer";
import { MOTION_SOURCE_VERSION } from "./idle/registry";
import { coerceDisplay, DEFAULT_DISPLAY, type DisplaySettings } from "./display";
import { pollCursorLook, setCursorLookEnabled, ensurePointerFallback } from "./cursor-look";
import { captureCarryRoot, releaseCarryRoot, setCarryLean } from "./carry-lean";
import { setSeatedPose } from "./seat-pose";
import { applySpringImpulse } from "./spring-impulse";
import { tauriListen, tauriInvoke, convertFileSrcUrl, currentWindowLabel } from "../vendor/tauri-events";
// Shared backend-call retry: plugin-context invokes occasionally never
// resolve on macOS (see retry.ts) — the boot sequence must converge.
import { callWithRetry } from "../retry";
import { registerAvatarReplyShaping } from "../reply-shaping";

type FpsCap = "thirty" | "sixty" | "uncapped";

type PerfConfigShape = {
  max_pixel_ratio: number;
  fps_cap: FpsCap;
  antialias: boolean;
};

const DISPLAY_STORAGE_KEY = "display";

// Scratch for the per-frame carry root displacement (see the frame loop).
const _carryDelta = new Vector3();

const fpsFrom = (cap: FpsCap): number | null =>
  cap === "thirty" ? 30 : cap === "sixty" ? 60 : null;

// Web-bridge browser page (the host's bridge.ts sets the flag before plugins
// activate; covers both the :1421/app route and vite-dev ?web=1). A tab has
// no desktop window: click-through pixel probes never run there, and the
// host cursor poll would just be WebSocket round trips.
const isWebBridgePage = (): boolean =>
  typeof window !== "undefined" && "__COMPANION_WEB_BRIDGE__" in window;

// ─── Engine error surface (drives the main-window error overlay) ───

type ErrorListener = (message: string) => void;
const errorListeners = new Set<ErrorListener>();

/** Subscribe to engine/model-load failures (main window only). */
export function onEngineError(l: ErrorListener): () => void {
  errorListeners.add(l);
  return () => errorListeners.delete(l);
}

function reportError(message: string): void {
  errorListeners.forEach((l) => l(message));
}

/** Alpha byte under a CSS point of the renderer's drawing buffer, or null. */
function canvasPixelAlpha(
  scene: SceneHandle,
  cssX: number,
  cssY: number,
): number | null {
  try {
    const gl = scene.renderer.getContext();
    const dpr = scene.renderer.getPixelRatio();
    const x = Math.floor(cssX * dpr);
    // GL origin is bottom-left; the CSS point is top-left.
    const y = Math.floor(gl.drawingBufferHeight - cssY * dpr);
    if (x < 0 || y < 0 || x >= gl.drawingBufferWidth || y >= gl.drawingBufferHeight) {
      return null;
    }
    const px = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[3];
  } catch {
    return null;
  }
}

/**
 * Lowest visible avatar row in window-local CSS coordinates (top-left origin).
 * Called once at drag end by the host's window-sitting stick path, so a full
 * buffer readback is acceptable. Scanning GL rows from the bottom up finds the
 * feet/shadow edge without walking the whole image top-to-bottom.
 */
function canvasLowestOpaqueY(scene: SceneHandle): number | null {
  try {
    const gl = scene.renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    if (width <= 0 || height <= 0) return null;

    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    const alphaThreshold = 12;
    for (let glY = 0; glY < height; glY += 1) {
      const rowStart = glY * width * 4;
      for (let x = 0; x < width; x += 1) {
        if (pixels[rowStart + x * 4 + 3] > alphaThreshold) {
          const dpr = scene.renderer.getPixelRatio() || 1;
          // glY is measured from the bottom. Convert the top edge of that
          // physical row to CSS top-left coordinates.
          return Math.max(0, (height - (glY + 1)) / dpr);
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

// The hip bone sits inside the pelvis; the actual seated contact surface is a
// little below it. This world-space drop is projected with the bone, so it
// scales with the model and display transform instead of being a fixed CSS
// guess.
const SEAT_PELVIS_DROP_M = 0.12;
const seatWorld = new Vector3();

/** Projected pelvis/contact point in window-local CSS pixels. */
function canvasSeatAnchor(
  scene: SceneHandle,
  vrm: VRMHandle["vrm"] | null | undefined,
): { x: number; y: number } | null {
  const humanoid = vrm?.humanoid;
  const hips = humanoid?.getRawBoneNode("hips") ?? null;
  if (!humanoid || !hips) return null;
  try {
    hips.getWorldPosition(seatWorld);
    // The stage scale is the user's display scale; keep the pelvis offset in
    // screen proportion to the rest of the model.
    seatWorld.y -= SEAT_PELVIS_DROP_M * scene.stage.scale.y;
    seatWorld.project(scene.camera);

    const canvas = scene.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return null;

    const x = (seatWorld.x * 0.5 + 0.5) * width;
    const y = (-seatWorld.y * 0.5 + 0.5) * height;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  } catch {
    return null;
  }
}

// ─── Big-asset loading: fetch by path, fall back to base64 ───

/** Fetch model/animation bytes from the plugin backend. Prefers the backend's
 *  `*_path` command + a fetch through the asset protocol (desktop) or the web
 *  bridge's asset route (browser); falls back to the base64 command. The
 *  base64 path costs a multi-MB JSON round trip: it serializes on the
 *  backend, then the page parses the whole frame on its main thread — and on
 *  web pages every other bridge frame (typing, invokes) queues behind it in
 *  the socket's send order. The fallback covers host backends that predate
 *  the path commands and paths that aren't fetchable (dev-checkout assets
 *  outside the app-data scope). */
async function fetchAssetBytes(
  ctx: PluginContext,
  pathMethod: string,
  pathArgs: Record<string, unknown> | undefined,
  base64Method: string,
  base64Args: Record<string, unknown> | undefined,
  base64Opts?: { timeoutMs: number; retries: number },
): Promise<ArrayBuffer> {
  const path = await callWithRetry(
    () => ctx.backend.call<string>(pathMethod, pathArgs),
    ctx.log,
    pathMethod,
  ).catch(() => null);
  const url = path != null ? convertFileSrcUrl(path) : undefined;
  if (url) {
    try {
      const res = await fetch(url);
      // A scope-rejected path surfaces as a non-ok response, not a throw.
      if (res.ok) return await res.arrayBuffer();
    } catch {
      /* fall through to the base64 loader */
    }
  }
  const base64 = await callWithRetry(
    () => ctx.backend.call<string>(base64Method, base64Args),
    ctx.log,
    base64Method,
    base64Opts,
  );
  return base64ToArrayBuffer(base64);
}

// ─── Engine lifecycle ───

let activeStop: (() => void) | null = null;

/** Start the avatar engine on the given canvas. Idempotent: a start while
 *  one is already running is a no-op (StrictMode remounts stop first). */
export function startAvatarEngine(ctx: PluginContext, canvas: HTMLCanvasElement): void {
  if (activeStop) return;
  activeStop = runEngine(ctx, canvas);
}

/** Stop the engine and return the bus to no-ops (main window unmount). */
export function stopAvatarEngine(): void {
  activeStop?.();
  activeStop = null;
}

function runEngine(ctx: PluginContext, canvas: HTMLCanvasElement): () => void {
  let cancelled = false;
  let stopLoop = () => {};
  let cleanups: Array<() => void> = [];

  const handleRef = { current: null as VRMHandle | null };
  const exprRef = { current: null as ExpressionController | null };
  const lipsRef = { current: null as LipSyncController | null };
  const motionRef = { current: null as MotionController | null };
  const sceneRef = { current: null as ReturnType<typeof createScene> | null };
  const idleMixerRef = { current: null as IdleMixer | null };
  const displayRef = { current: { ...DEFAULT_DISPLAY } as DisplaySettings };
  let swapGen = 0;
  let shapingTimer: ReturnType<typeof setTimeout> | null = null;

  // The reply prompt/schema list every registered motion/emotion name, so any
  // registry change must re-register it. Registration is bursty (activation's
  // library push, bundled clip loads, an import's reload), so coalesce into a
  // single refresh per burst instead of rebuilding the schema per entry.
  const refreshShaping = () => {
    if (shapingTimer !== null) clearTimeout(shapingTimer);
    shapingTimer = setTimeout(() => {
      shapingTimer = null;
      if (!cancelled) registerAvatarReplyShaping(ctx);
    }, 100);
  };

  const applyDisplay = () => {
    sceneRef.current?.setDisplay(displayRef.current);
    setCursorLookEnabled(displayRef.current.tracking);
  };

  const attachVrmTo = (scene: ReturnType<typeof createScene>, vrm: VRMHandle) => {
    const prev = handleRef.current;
    if (prev) {
      scene.stage.remove(prev.scene);
      VRMUtils.deepDispose(prev.scene);
    }
    resetIdleState();
    handleRef.current = vrm;
    vrm.scene.position.y = 0.6;
    // Carry reaction (carry-lean.ts): lags this root opposite window drags
    // around the just-placed rest position.
    captureCarryRoot(vrm.scene);
    scene.stage.add(vrm.scene);
    // The engine drives the NORMALIZED rig (autoUpdateHumanBones stays on, the
    // three-vrm default): every frame the idle pose + motion sampler write the
    // normalized bones and vrm.update() propagates them onto the raw skeleton —
    // the vrma-editor reference's pipeline, identical for VRM 0.x and 1.0.
    if (vrm.vrm) {
      captureGroundReference(vrm.vrm);
    }
    if (exprRef.current) {
      exprRef.current.setVrm(vrm.vrm);
    } else {
      exprRef.current = new ExpressionController(vrm.vrm);
    }
    if (lipsRef.current) {
      lipsRef.current.setVrm(vrm.vrm);
    } else {
      lipsRef.current = new LipSyncController(vrm.vrm);
    }
    if (!motionRef.current) {
      motionRef.current = new MotionController();
    }
  };

  const resolveModel = async (id: string): Promise<VRMHandle> => {
    // Model bytes come from this plugin's own backend: custom models from its
    // data dir, the built-in demo from the plugin package's own assets (the
    // host ships no model files of its own). Fetched over the asset protocol /
    // web-bridge asset route when possible (see fetchAssetBytes). The base64
    // fallback keeps extra headroom — during boot the busy webview can delay
    // a multi-MB response past the default 8s timeout, and re-issuing would
    // stack duplicate 20MB+ transfers, so each attempt gets more time and
    // fewer retries.
    const bytes = id.startsWith("custom:")
      ? await fetchAssetBytes(
          ctx,
          "vrm.model_path",
          { id },
          "vrm.load_model",
          { id },
          { timeoutMs: 30_000, retries: 3 },
        )
      : await fetchAssetBytes(
          ctx,
          "vrm.builtin_model_path",
          undefined,
          "vrm.load_builtin_model",
          undefined,
          { timeoutMs: 30_000, retries: 3 },
        );
    const handle = await loadVRM(bytes);
    return handle;
  };

  const swapTo = async (id: string) => {
    const gen = ++swapGen;
    try {
      const vrm = await resolveModel(id);
      const scene = sceneRef.current;
      if (gen !== swapGen || !scene) {
        VRMUtils.deepDispose(vrm.scene);
        return;
      }
      attachVrmTo(scene, vrm);
      ctx.log.info(`model attached: ${id}`);
    } catch (e) {
      if (gen === swapGen) {
        reportError(e instanceof Error ? e.message : String(e));
        ctx.log.error(`model load failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  // Expose live avatar control to other plugins (via ctx.avatar). Handlers
  // close over this engine's scene/controllers; the bus defaults to no-ops
  // in the settings window, where this engine never runs.
  ctx.avatar.provide({
    setEmotion: (name) => exprRef.current?.setEmotion(name as never),
    triggerMotion: (name) => {
      idleMixerRef.current?.notifyBusy();
      motionRef.current?.trigger(name as never);
    },
    setViseme: (name, weight) => {
      if (name === "neutral") {
        lipsRef.current?.stop();
      } else {
        lipsRef.current?.setViseme(name as never, weight);
      }
    },
    registerMotion: (def) => {
      registerCustom(def as never, async (source) =>
        parseVrmaAnimation(await base64ToArrayBuffer(source)),
      );
      refreshShaping();
    },
    registerEmotion: (def) => {
      registerCustomEmotion(def as never);
      refreshShaping();
    },
    loadModel: async (source) => {
      if (source.base64) {
        const vrm = await loadVRM(await base64ToArrayBuffer(source.base64));
        const scene = sceneRef.current;
        if (!cancelled && scene) attachVrmTo(scene, vrm);
        return;
      }
      if (source.id) await swapTo(source.id);
    },
    loadVrmaBase64: async (data, name) => {
      const vrm = handleRef.current?.vrm;
      if (!vrm) throw new Error("VRM model not loaded");
      return loadVrma(await base64ToArrayBuffer(data), name, vrm);
    },
    reloadLibrary: (motions, emotions) => {
      clearCustomMotions();
      clearCustomEmotions();
      for (const m of motions) {
        registerCustom(m as never, async (source) =>
          parseVrmaAnimation(await base64ToArrayBuffer(source)),
        );
      }
      for (const e of emotions) {
        registerCustomEmotion(e as never);
      }
      // The reply schema enumerates motion/emotion names — refresh it so new
      // (or deleted) custom clips leave the prompt lists live.
      registerAvatarReplyShaping(ctx);
    },
    describeCapabilities: () => ({
      emotions: listEmotionNames(),
      motions: listMotionNames(),
    }),
    pixelAlphaAt: (x, y) => {
      const scene = sceneRef.current;
      return scene ? canvasPixelAlpha(scene, x, y) : null;
    },
    lowestOpaqueY: () => {
      const scene = sceneRef.current;
      return scene ? canvasLowestOpaqueY(scene) : null;
    },
    seatAnchor: () => {
      const scene = sceneRef.current;
      const vrm = handleRef.current?.vrm;
      return scene ? canvasSeatAnchor(scene, vrm) : null;
    },
    setSitting: (sitting) => setSeatedPose(sitting),
    setCarry: (lean) => setCarryLean(lean),
  });

  // Register the reply shape only after the handlers install: the bus queues
  // library registrations (activation's pushLibrary) until this point, so
  // this is the first moment the registries hold the complete sets the
  // schema enums are built from. Refreshed again on every reloadLibrary.
  registerAvatarReplyShaping(ctx);

  void (async () => {
    // The boot retries as a whole (individual steps retry via callWithRetry):
    // a step exhausting its retries inside the startup activation storm used
    // to leave the app permanently avatar-less with only a console line — a
    // fresh run once the window has settled converges, and only a second
    // consecutive failure surfaces the error overlay.
    for (let bootAttempt = 1; bootAttempt <= 2; bootAttempt++) {
      try {
        // Perf config lives in this plugin's backend; the engine reads it
        // directly. Retried like every boot read — an invoke response eaten
        // while the window is busy would otherwise stall the whole boot
        // silently (the one step that had no retry).
        const perf = await callWithRetry(
          () => ctx.backend.call<PerfConfigShape>("vrm.get_performance_config"),
          ctx.log,
          "get_performance_config",
        );
        if (cancelled) return;

        const scene = createScene(canvas, {
          maxPixelRatio: perf.max_pixel_ratio,
          fpsCap: fpsFrom(perf.fps_cap),
          antialias: perf.antialias,
          // Desktop keeps the drawing buffer readable for the click-through
          // pixel probe; a browser tab has no click-through, so skip the
          // per-frame cost.
          preserveDrawingBuffer: !isWebBridgePage(),
        });
        sceneRef.current = scene;
        idleMixerRef.current = new IdleMixer();

        // Bundled animation clips (assets/animations/): Idle.vrma drives the
        // base idle on the normalized rig (replacing the manual pose
        // fallback), and nod/shake/think override their hand-coded poses.
        // Failures fall back to the manual layers — fire-and-forget.
        void (async () => {
          try {
            const names = await callWithRetry(
              () => ctx.backend.call<string[]>("vrm.list_builtin_animations"),
              ctx.log,
              "list_builtin_animations",
            );
            for (const name of names ?? []) {
              const bytes = await fetchAssetBytes(
                ctx,
                "vrm.builtin_animation_path",
                { name },
                "vrm.load_builtin_animation",
                { name },
              );
              const anim = await parseVrmaAnimation(bytes);
              if (/^idle/i.test(name)) {
                setIdleClip(anim);
                ctx.log.info("builtin idle clip loaded: ${name} (${anim.duration.toFixed(1)}s)");
              } else {
                registerCustom({
                  name,
                  duration: anim.duration,
                  version: MOTION_SOURCE_VERSION,
                  // The registered def keeps the clip's base64 source (the
                  // format persisted for custom motions); converting the
                  // fetched bytes back is trivial at these clip sizes.
                  pose: { fmt: 6, source: arrayBufferToBase64(bytes) },
                  anim,
                  description: `built-in ${name} animation`,
                } as never);
                ctx.log.info(`builtin animation registered: ${name}`);
              }
            }
            // These clips register as customs after the reply shape was
            // built, so the LLM's motion list would otherwise miss them
            // (head_pet never appears anywhere else).
            refreshShaping();
          } catch (err) {
            ctx.log.warn(
              `builtin animation assets unavailable (${err instanceof Error ? err.message : String(err)}); using manual pose fallbacks`,
            );
          }
        })();

        // Persisted display settings, so scale/offset/tracking survive
        // reloads (same storage key the settings section writes).
        try {
          const stored = await ctx.storage.get<unknown>(DISPLAY_STORAGE_KEY);
          if (stored) displayRef.current = coerceDisplay(stored);
        } catch {
          /* defaults are fine */
        }
        applyDisplay();

        let initialId = "builtin:demo";
        // A VRM window may be pinned to its own model (Settings → General →
        // Avatar Windows). None means follow the global active model. Outside
        // the desktop host (web bridge / plain browser) the host command is
        // unavailable, so fall through to the active model.
        let pinned: string | null = null;
        try {
          const label = currentWindowLabel();
          if (label) {
            pinned = await tauriInvoke<string | null>("avatar_window_get_model", {
              label,
            });
          }
        } catch {
          /* not running in the desktop host */
        }
        if (pinned) {
          initialId = pinned;
        } else {
          try {
            const stored = await callWithRetry(
              () => ctx.backend.call<string | null>("vrm.get_active_model"),
              ctx.log,
              "active model lookup",
            );
            if (stored) initialId = stored;
          } catch (e) {
            // Fall back to the demo model, but leave a trace: a silent catch
            // here read as "the app always loads the demo model".
            ctx.log.warn(`active model lookup failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const vrm = await resolveModel(initialId);
        if (cancelled) {
          scene.dispose();
          return;
        }
        attachVrmTo(scene, vrm);
        ctx.log.info(`model attached: ${initialId}`);

        stopLoop = frameLoop(scene, (dt, t) => {
          const handle = handleRef.current;
          // Model-local root position before this frame's carry smoothing;
          // the delta after idleAnimation is exactly the carry root shift.
          const rootX = handle?.scene.position.x ?? 0;
          const rootY = handle?.scene.position.y ?? 0;
          exprRef.current?.update(dt);
          lipsRef.current?.update(dt);
          const busy = motionRef.current?.isActive() === true;
          const pick = idleMixerRef.current?.tick(dt, { busy });
          if (pick) motionRef.current?.trigger(pick);
          const mo = motionRef.current?.update(dt);
          setMotionOverride(
            mo?.state ?? null,
            mo?.absolute ?? false,
            mo?.fade ?? 1,
            mo?.hipsPos ?? null,
            mo?.hipsRestY,
          );
          // Pose the normalized rig (idle + motion), then propagate onto the
          // raw skeleton and run the remaining components — the reference
          // editor's applyPose → vrm.update order.
          if (handle) idleAnimation(handle, t, dt, exprRef.current);
          if (handle?.vrm) {
            // Spring-bone inertia for the carry shift: centered joints
            // otherwise see none (spring-impulse.ts). Root units are
            // stage-local, the impulse wants world units.
            _carryDelta
              .set(
                handle.scene.position.x - rootX,
                handle.scene.position.y - rootY,
                0,
              )
              .multiplyScalar(scene.stage.scale.x);
            applySpringImpulse(handle.vrm, _carryDelta);
          }
          handle?.vrm?.update(dt);
          if (handle) postIdleAnimation(handle);
        });
        return;
      } catch (e) {
        if (cancelled) return;
        // Drop any partial scene from the failed attempt before retrying.
        sceneRef.current?.dispose();
        sceneRef.current = null;
        if (bootAttempt === 2) {
          reportError(e instanceof Error ? e.message : String(e));
          return;
        }
        ctx.log.warn(
          `avatar boot failed (${e instanceof Error ? e.message : String(e)}); retrying once`,
        );
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (cancelled) return;
      }
    }
  })();

  // Plugin-namespaced broadcast: perf changes retune the renderer. The
  // backend emits "perf-changed" on set; ctx.events scopes it to this
  // plugin's host channel (plugin:vrm:perf-changed).
  const offPerf = ctx.events.on("perf-changed", (raw) => {
    const cfg = raw as PerfConfigShape;
    sceneRef.current?.setPerf({
      maxPixelRatio: cfg.max_pixel_ratio,
      fpsCap: fpsFrom(cfg.fps_cap),
    });
  });
  if (cancelled) offPerf();
  else cleanups.push(offPerf);
  // Plugin-namespaced broadcast from the settings Display section (see
  // DisplaySection.tsx): retune the stage transform + cursor tracking.
  const offDisplay = ctx.events.on("display-changed", (raw) => {
    displayRef.current = coerceDisplay(raw);
    applyDisplay();
  });
  if (cancelled) offDisplay();
  else cleanups.push(offDisplay);
  // Cursor tracking: the idle pose blends the angles in (see cursor-look.ts).
  // Desktop pages poll the host's window-local cursor every 120ms. A
  // web-bridge browser page skips the poll — every probe would be a pure
  // WebSocket round trip, and the coords are relative to the desktop pet
  // window anyway, not the tab. It uses the document pointermove fallback
  // instead: real events, correct coordinates, zero IPC.
  if (isWebBridgePage()) {
    ensurePointerFallback();
  } else {
    const pollId = window.setInterval(pollCursorLook, 120);
    if (cancelled) window.clearInterval(pollId);
    else cleanups.push(() => window.clearInterval(pollId));
  }
  // Host-global broadcast: idle-mixer changes reload the mixer config.
  void tauriListen("idle-mixer-changed", () => {
    idleMixerRef.current?.setConfig(loadIdleMixer());
  })
    .then((off) => {
      if (cancelled) off();
      else cleanups.push(off);
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    if (shapingTimer !== null) {
      clearTimeout(shapingTimer);
      shapingTimer = null;
    }
    ctx.avatar.provide({}); // back to no-ops; live handlers died with the scene
    setCarryLean(null); // settle the carry pose; the root dies with the scene
    setSeatedPose(false);
    releaseCarryRoot();
    for (const off of cleanups) off();
    cleanups = [];
    swapGen++;
    stopLoop();
    sceneRef.current?.dispose();
    sceneRef.current = null;
  };
}
