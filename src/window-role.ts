// Window-role helpers for the VRM plugin. The desktop host labels VRM
// windows `avatar-1`, `avatar-2`, … (Settings is `settings`); the lowest
// numbered open avatar window is the primary one.

export const AVATAR_PREFIX = "avatar-";

/** Numeric suffix of an `avatar-<n>` label (`n >= 1`), or null. */
export function avatarIndex(label: string): number | null {
  if (!label.startsWith(AVATAR_PREFIX)) return null;
  const rest = label.slice(AVATAR_PREFIX.length);
  if (!/^\d+$/.test(rest)) return null;
  const n = Number(rest);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export function isAvatarWindowLabel(label: string): boolean {
  return avatarIndex(label) !== null;
}

/** The lowest-numbered avatar label, or null when none is open. */
export function primaryAvatarLabel(labels: string[]): string | null {
  const sorted = labels
    .filter(isAvatarWindowLabel)
    .sort((a, b) => (avatarIndex(a) ?? 0) - (avatarIndex(b) ?? 0));
  return sorted[0] ?? null;
}

export function isPrimaryAvatarWindow(
  label: string,
  labels: string[],
): boolean {
  return isAvatarWindowLabel(label) && primaryAvatarLabel(labels) === label;
}
