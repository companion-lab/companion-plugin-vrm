// Window-motion inertia for VRM spring bones (hair, skirt, ribbons).
//
// three-vrm integrates each spring joint in "center space" when the joint has
// a center (the VRM spring center, usually the hips): the verlet tails are
// kept relative to that center. When the WHOLE model moves, the center moves
// with it, so the simulation sees no relative motion at all. That is by
// design for apps that teleport avatars around, but it also cancels the
// carry-lean root shift (carry-lean.ts) that is supposed to make hair and
// clothes swing while the window is dragged.
//
// The fix is a verlet impulse: feed the per-frame world displacement of the
// model into each joint's previous-tail history, expressed in center space.
// The next integration step then sees a tail velocity opposite the motion —
// exactly the lag a world-space simulation would produce. Joints without a
// center already simulate in world space (the root shift reaches them
// naturally), so they are skipped to avoid doubling the effect.

import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/** Fraction of the measured model motion that becomes spring inertia. 1
 *  matches what the root shift does for center-less joints; kept as a knob
 *  for feel. */
export const SPRING_IMPULSE_GAIN = 1;

// three-vrm keeps its verlet history in private fields (there is no public
// force API). The pinned three-vrm version makes the shape stable; the
// guards below turn this into a no-op if it ever changes.
type VerletJoint = {
  center: THREE.Object3D | null;
  _prevTail?: THREE.Vector3;
};

const _invCenter = new THREE.Matrix4();
const _origin = new THREE.Vector3();
const _delta = new THREE.Vector3();

/** Push a world-space displacement into every centered spring joint's verlet
 *  history. Call once per rendered frame, after the pose has moved the model
 *  and before vrm.update(dt) integrates the springs. */
export function applySpringImpulse(
  vrm: VRM | null,
  worldDelta: THREE.Vector3,
): void {
  if (!vrm || worldDelta.lengthSq() === 0) return;
  const joints = vrm.springBoneManager?.joints;
  if (!joints) return;
  for (const joint of joints as unknown as Iterable<VerletJoint>) {
    const center = joint.center;
    const prevTail = joint._prevTail;
    if (!center || !prevTail) continue;
    // World displacement as a direction in center space: only the linear
    // part of the inverse center transform matters, so the center's
    // translation cancels out.
    _invCenter.copy(center.matrixWorld).invert();
    _origin.setFromMatrixPosition(_invCenter);
    _delta.copy(worldDelta).applyMatrix4(_invCenter).sub(_origin);
    prevTail.addScaledVector(_delta, SPRING_IMPULSE_GAIN);
  }
}
