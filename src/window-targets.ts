// Pure helpers for choosing a foreign window to sit on. The host enumerates
// every visible top-level window; this module only decides which entries look
// like browsers and how to keep the active attachment visible in the picker.

import type { SittingStatus, SitTarget } from "./window-sitting";

export type WindowTargetLike = Pick<
  SitTarget,
  "id" | "appName" | "title" | "width" | "height"
> & { minimized?: boolean };

// Normalized app names seen across the three host backends:
// - macOS: owner name, e.g. "Google Chrome", "Safari", "Arc"
// - Windows: process stem, e.g. "chrome", "msedge", "brave"
// - X11: WM_CLASS, e.g. "google-chrome", "microsoft-edge", "firefox"
//
// Matching whole words/phrases avoids treating "Archive Utility" as Arc.
const BROWSER_APP_NAMES = [
  "google chrome",
  "chrome canary",
  "chrome beta",
  "chrome dev",
  "chromium",
  "chrome",
  "microsoft edge",
  "msedge",
  "edge",
  "mozilla firefox",
  "firefox developer edition",
  "firefox nightly",
  "firefox",
  "brave browser",
  "brave",
  "safari technology preview",
  "safari",
  "arc browser",
  "arc",
  "opera gx",
  "opera developer",
  "opera beta",
  "opera",
  "vivaldi",
  "zen browser",
  "zen",
  "duckduckgo browser",
  "duckduckgo",
  "orion",
  "epiphany",
  "gnome web",
  "browser",
] as const;

// Windows/Linux browser titles usually end with the browser name after a dash.
// macOS owner names are reliable, but this also covers odd WM_CLASS values.
const BROWSER_TITLE_SUFFIXES = [
  /[-–—]\s*(?:google chrome|chrome|chromium)$/i,
  /[-–—]\s*(?:microsoft edge|msedge|edge)$/i,
  /[-–—]\s*(?:mozilla firefox|firefox(?: developer edition| nightly)?)$/i,
  /[-–—]\s*brave(?: browser)?$/i,
  /[-–—]\s*safari(?: technology preview)?$/i,
  /[-–—]\s*arc(?: browser)?$/i,
  /[-–—]\s*opera(?: gx| developer| beta)?$/i,
  /[-–—]\s*vivaldi$/i,
  /[-–—]\s*zen browser$/i,
  /[-–—]\s*duckduckgo(?: browser)?$/i,
];

function normalizeAppName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[_.]+/g, " ")
    .replace(/[-/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsAppName(appName: string, candidate: string): boolean {
  const phrase = escapeRegExp(candidate).replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|\\s)${phrase}(?:$|\\s)`, "i").test(appName);
}

function titleLooksLikeBrowser(title: string): boolean {
  const trimmed = title.trim();
  return BROWSER_TITLE_SUFFIXES.some((pattern) => pattern.test(trimmed));
}

export function isBrowserTarget(target: WindowTargetLike): boolean {
  const appName = normalizeAppName(target.appName ?? "");
  if (
    appName &&
    BROWSER_APP_NAMES.some((candidate) => containsAppName(appName, candidate))
  ) {
    return true;
  }
  return titleLooksLikeBrowser(target.title ?? "");
}

/**
 * Build the select options. When browser filtering is on, the currently
 * attached target is still prepended if it is a non-browser or minimized
 * window so the UI can show and detach it.
 */
export function selectTargetOptions(
  targets: SitTarget[],
  status: SittingStatus | null,
  showAll: boolean,
): SitTarget[] {
  const visible = showAll ? targets : targets.filter(isBrowserTarget);
  const current = status?.target;
  if (!current || visible.some((target) => target.id === current.id)) {
    return visible;
  }
  return [current, ...visible];
}

export function formatTargetLabel(target: WindowTargetLike): string {
  const appName = target.appName?.trim() || "Unknown app";
  const title = target.title?.trim();
  const size = `${Math.round(target.width)}×${Math.round(target.height)}`;
  const label = title ? `${appName} — ${title}` : `${appName} (${size})`;
  return target.minimized ? `${label} (minimized)` : label;
}
