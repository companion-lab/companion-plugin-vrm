import { describe, expect, it } from "vitest";
import {
  chunkOffsets,
  UPLOAD_CHUNK_BYTES,
  validateModelFile,
} from "./upload";

function fakeFile(name: string, size: number): File {
  return { name, size } as unknown as File;
}

describe("chunkOffsets", () => {
  it("splits sizes into aligned chunks", () => {
    expect(chunkOffsets(0)).toEqual([]);
    expect(chunkOffsets(10, 4)).toEqual([
      { offset: 0, length: 4 },
      { offset: 4, length: 4 },
      { offset: 8, length: 2 },
    ]);
    expect(chunkOffsets(UPLOAD_CHUNK_BYTES)).toEqual([
      { offset: 0, length: UPLOAD_CHUNK_BYTES },
    ]);

    const twoAndABit = chunkOffsets(UPLOAD_CHUNK_BYTES * 2 + 5);
    expect(twoAndABit.length).toBe(3);
    expect(twoAndABit[2].length).toBe(5);
  });
});

describe("validateModelFile", () => {
  it("accepts vrm and glb extensions case-insensitively", () => {
    expect(validateModelFile(fakeFile("Aoi.vrm", 1024))).toBeNull();
    expect(validateModelFile(fakeFile("avatar.GLB", 1024))).toBeNull();
  });

  it("rejects empty files and unsupported extensions", () => {
    expect(validateModelFile(fakeFile("Aoi.vrm", 0))).toMatch(/empty/i);
    expect(validateModelFile(fakeFile("notes.txt", 1024))).toMatch(/\.vrm or \.glb/i);
  });
});
