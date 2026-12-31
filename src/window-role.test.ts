import { describe, expect, it } from "vitest";
import {
  avatarIndex,
  isAvatarWindowLabel,
  isPrimaryAvatarWindow,
  primaryAvatarLabel,
} from "./window-role";

describe("window role helpers", () => {
  it("parses avatar-<n> labels with n >= 1", () => {
    expect(avatarIndex("avatar-1")).toBe(1);
    expect(avatarIndex("avatar-12")).toBe(12);
    expect(avatarIndex("avatar-0")).toBeNull();
    expect(avatarIndex("avatar-")).toBeNull();
    expect(avatarIndex("avatar-x")).toBeNull();
    expect(avatarIndex("settings")).toBeNull();
    expect(avatarIndex("")).toBeNull();
    expect(isAvatarWindowLabel("avatar-2")).toBe(true);
    expect(isAvatarWindowLabel("web")).toBe(false);
  });

  it("picks the lowest-numbered avatar label as primary", () => {
    expect(primaryAvatarLabel([])).toBeNull();
    expect(primaryAvatarLabel(["settings", "avatar-10", "avatar-2"])).toBe(
      "avatar-2",
    );
    expect(primaryAvatarLabel(["avatar-1", "avatar-2"])).toBe("avatar-1");
  });

  it("detects whether a label is the primary avatar", () => {
    expect(isPrimaryAvatarWindow("avatar-1", ["avatar-1", "avatar-2"])).toBe(
      true,
    );
    expect(isPrimaryAvatarWindow("avatar-2", ["avatar-1", "avatar-2"])).toBe(
      false,
    );
    expect(isPrimaryAvatarWindow("avatar-2", ["avatar-2", "avatar-10"])).toBe(
      true,
    );
    expect(isPrimaryAvatarWindow("settings", ["settings", "avatar-1"])).toBe(
      false,
    );
    expect(isPrimaryAvatarWindow("web", ["avatar-1"])).toBe(false);
  });
});
