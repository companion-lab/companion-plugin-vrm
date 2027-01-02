import { describe, expect, it } from "vitest";
import {
  formatTargetLabel,
  isBrowserTarget,
  selectTargetOptions,
} from "./window-targets";
import type { SittingStatus, SitTarget } from "./window-sitting";

function target(overrides: Partial<SitTarget> = {}): SitTarget {
  return {
    id: "win:1",
    appName: "Some App",
    title: "Window",
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
    minimized: false,
    ...overrides,
  };
}

describe("isBrowserTarget", () => {
  it.each([
    ["Google Chrome", "New Tab"],
    ["chrome", "New Tab"],
    ["Chromium", "Chromium"],
    ["Microsoft Edge", "New tab"],
    ["msedge", "New tab"],
    ["Firefox", "Mozilla Firefox"],
    ["firefox", "Example — Mozilla Firefox"],
    ["Brave Browser", "Brave"],
    ["Safari", "Start Page"],
    ["Arc", "Arc"],
    ["Opera GX", "Opera"],
    ["Vivaldi", "Vivaldi"],
    ["Zen Browser", "Zen"],
  ])("recognizes %s", (appName, title) => {
    expect(isBrowserTarget(target({ appName, title }))).toBe(true);
  });

  it("recognizes Linux hyphenated WM_CLASS names", () => {
    expect(
      isBrowserTarget(target({ appName: "google-chrome", title: "Docs" })),
    ).toBe(true);
    expect(
      isBrowserTarget(target({ appName: "microsoft-edge", title: "Docs" })),
    ).toBe(true);
  });

  it("does not treat similarly named native apps as browsers", () => {
    expect(
      isBrowserTarget(target({ appName: "Archive Utility", title: "Archive" })),
    ).toBe(false);
    expect(isBrowserTarget(target({ appName: "Finder", title: "Desktop" }))).toBe(
      false,
    );
    expect(
      isBrowserTarget(target({ appName: "Notes", title: "Chrome research" })),
    ).toBe(false);
  });

  it("uses browser title suffixes when app metadata is missing", () => {
    expect(
      isBrowserTarget(target({ appName: "", title: "Example - Google Chrome" })),
    ).toBe(true);
    expect(
      isBrowserTarget(target({ appName: "", title: "Example — Mozilla Firefox" })),
    ).toBe(true);
  });
});

describe("selectTargetOptions", () => {
  const chrome = target({ id: "chrome", appName: "Google Chrome" });
  const finder = target({ id: "finder", appName: "Finder" });
  const targets = [chrome, finder];

  it("filters to browsers by default", () => {
    expect(selectTargetOptions(targets, null, false).map((t) => t.id)).toEqual([
      "chrome",
    ]);
  });

  it("returns all targets when showAll is true", () => {
    expect(selectTargetOptions(targets, null, true).map((t) => t.id)).toEqual([
      "chrome",
      "finder",
    ]);
  });

  it("keeps an attached non-browser target visible while filtering", () => {
    const status: SittingStatus = {
      attached: true,
      target: finder,
      offsetX: 0,
      offsetY: 0,
      supported: true,
    };
    expect(selectTargetOptions(targets, status, false).map((t) => t.id)).toEqual([
      "finder",
      "chrome",
    ]);
  });

  it("keeps an attached minimized target even when list excludes it", () => {
    const minimized = target({
      id: "chrome-min",
      appName: "Google Chrome",
      minimized: true,
    });
    const status: SittingStatus = {
      attached: true,
      target: minimized,
      offsetX: 0,
      offsetY: 0,
      supported: true,
    };
    expect(selectTargetOptions([chrome], status, false).map((t) => t.id)).toEqual([
      "chrome-min",
      "chrome",
    ]);
  });
});

describe("formatTargetLabel", () => {
  it("includes app, title, size fallback, and minimized state", () => {
    expect(
      formatTargetLabel(target({ appName: "Safari", title: "Example" })),
    ).toBe("Safari — Example");
    expect(
      formatTargetLabel(target({ appName: "Safari", title: "", width: 1024, height: 768 })),
    ).toBe("Safari (1024×768)");
    expect(
      formatTargetLabel(
        target({ appName: "Safari", title: "Example", minimized: true }),
      ),
    ).toBe("Safari — Example (minimized)");
  });
});
