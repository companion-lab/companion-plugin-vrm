import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { VRMSpringBoneJoint, type VRM } from "@pixiv/three-vrm";
import { applySpringImpulse } from "./spring-impulse";

// A minimal hair-like chain (hips → bone → child) with a real three-vrm joint,
// wrapped in the only VRM surface the module touches: the spring manager.
function makeRig(withCenter: boolean) {
  const root = new THREE.Group();
  const hips = new THREE.Object3D();
  root.add(hips);
  const bone = new THREE.Object3D();
  bone.position.set(0, 0.1, 0);
  hips.add(bone);
  const child = new THREE.Object3D();
  child.position.set(0, 0.1, 0);
  bone.add(child);
  const joint = new VRMSpringBoneJoint(
    bone,
    child,
    { stiffness: 0.5, dragForce: 0.4 },
    [],
  );
  if (withCenter) joint.center = hips;
  root.updateMatrixWorld(true);
  joint.setInitState();
  const vrm = {
    springBoneManager: { joints: new Set([joint]) },
  } as unknown as VRM;
  return { root, joint, vrm };
}

const prevTail = (joint: VRMSpringBoneJoint) =>
  (joint as unknown as { _prevTail: THREE.Vector3 })._prevTail;

const step = (root: THREE.Object3D, joint: VRMSpringBoneJoint) => {
  root.updateMatrixWorld(true);
  joint.update(1 / 60);
};

describe("applySpringImpulse", () => {
  it("makes a centered spring lag opposite the model motion", () => {
    const { root, joint, vrm } = makeRig(true);
    const rest = joint.bone.quaternion.clone();
    for (let i = 0; i < 10; i++) step(root, joint);

    root.position.x += 0.05;
    applySpringImpulse(vrm, new THREE.Vector3(0.05, 0, 0));
    step(root, joint);

    // Opposite of the +x motion: the tail bends toward -x.
    const boneWorld = joint.bone.getWorldPosition(new THREE.Vector3());
    const tailWorld = joint.bone.localToWorld(joint.child!.position.clone());
    expect(rest.angleTo(joint.bone.quaternion)).toBeGreaterThan(0.01);
    expect(tailWorld.x - boneWorld.x).toBeLessThan(0);
  });

  it("leaves center-less joints alone (world-space sim already reacts)", () => {
    const { joint, vrm } = makeRig(false);
    const before = prevTail(joint).clone();
    applySpringImpulse(vrm, new THREE.Vector3(0.05, 0, 0));
    expect(prevTail(joint).equals(before)).toBe(true);
  });

  it("is a no-op for zero motion and for a missing spring manager", () => {
    const { joint, vrm } = makeRig(true);
    const before = prevTail(joint).clone();
    applySpringImpulse(vrm, new THREE.Vector3());
    expect(prevTail(joint).equals(before)).toBe(true);
    applySpringImpulse(null, new THREE.Vector3(0.05, 0, 0));
    expect(prevTail(joint).equals(before)).toBe(true);
  });
});
