// Procedural seated pose for window-edge perching.
//
// The host moves the transparent avatar window so the pelvis contact point
// lands on a foreign window's top edge. This module only changes the normalized
// humanoid rotations: thighs come forward, knees bend, and the lower legs hang
// down in front of the target window. The upper body continues to use the
// normal idle/cursor/carry pose, so breathing and reactions stay alive.

import * as THREE from "three";
import type { VRMHumanBoneName, VRMHumanoid } from "@pixiv/three-vrm";

const FOLLOW_RATE = 9;

let targetWeight = 0;
let currentWeight = 0;

const targetQuat = new THREE.Quaternion();
const euler = new THREE.Euler();

// Canonical-space euler angles (YXZ), matching idle/animation.ts. Negative X on
// the legs rotates the downward leg vector toward +Z (forward); positive X at
// the knee folds the shin back relative to the thigh, leaving it hanging down.
const SEATED_ROTATIONS: Partial<
  Record<VRMHumanBoneName, readonly [number, number, number]>
> = {
  hips: [-0.05, 0, 0],
  leftUpperLeg: [-1.42, 0, 0.07],
  rightUpperLeg: [-1.42, 0, -0.07],
  leftLowerLeg: [1.32, 0, 0],
  rightLowerLeg: [1.32, 0, 0],
  leftFoot: [0.1, 0, 0],
  rightFoot: [0.1, 0, 0],
};

/** Smoothly enter (true) or leave (false) the seated pose. */
export function setSeatedPose(active: boolean): void {
  targetWeight = active ? 1 : 0;
}

/** Current blend weight; used to disable standing-only ground correction. */
export function seatedPoseWeight(): number {
  return currentWeight;
}

/** Test/reset helper. */
export function resetSeatedPoseForTests(): void {
  targetWeight = 0;
  currentWeight = 0;
}

function updateWeight(dt: number): number {
  const k = 1 - Math.exp(-Math.max(0, dt) * FOLLOW_RATE);
  currentWeight += (targetWeight - currentWeight) * k;
  if (Math.abs(targetWeight - currentWeight) < 0.001) {
    currentWeight = targetWeight;
  }
  return currentWeight;
}

/**
 * Blend the seated pose over the pose already written by idle/motion code.
 * `vrmIsVrm0` applies the same π-yaw conjugation as the rest of the canonical
 * pose pipeline for VRM 0.x models.
 */
export function applySeatedPose(
  humanoid: VRMHumanoid | null | undefined,
  vrmIsVrm0: boolean,
  dt: number,
): void {
  const weight = updateWeight(dt);
  if (!humanoid || weight <= 0.001) return;

  for (const [name, rotation] of Object.entries(SEATED_ROTATIONS) as Array<
    [VRMHumanBoneName, readonly [number, number, number]]
  >) {
    const bone = humanoid.getNormalizedBoneNode(name);
    if (!bone) continue;

    euler.set(rotation[0], rotation[1], rotation[2], "YXZ");
    targetQuat.setFromEuler(euler);
    if (vrmIsVrm0) {
      targetQuat.set(-targetQuat.x, targetQuat.y, -targetQuat.z, targetQuat.w);
    }
    bone.quaternion.slerp(targetQuat, weight);
  }
}
