// Chunked VRM/GLB model import transport.
//
// The one-shot base64 JSON path (`vrm.save_model`) carries a large
// texture-heavy model as one full-size string through the webview, IPC, serde,
// FFI, base64 decode, and file write. That multiplies peak memory several
// times over and can OOM/abort the Linux release. Uploads instead cross IPC in
// ~1 MiB offset-checked chunks into a backend staging session, mirroring the
// proven l2d importer:
//
//   vrm.import_begin { name }             -> { token }
//   vrm.import_chunk { token, offset, base64 }
//   vrm.import_commit { token, name }     -> ModelMeta

import type { PluginContext } from "@companion-lab/plugin";
import { fileToBase64 } from "./engine/base64";
import { callWithRetry } from "./retry";
import type { ModelMeta } from "./backend";

export const UPLOAD_CHUNK_BYTES = 1 << 20; // 1 MiB of raw model bytes per chunk

export type UploadProgress = {
  sentBytes: number;
  totalBytes: number;
};

export type UploadModelResult = ModelMeta;

/** Chunk plan for a byte size (pure, tested). */
export function chunkOffsets(
  size: number,
  chunkBytes = UPLOAD_CHUNK_BYTES,
): Array<{ offset: number; length: number }> {
  const chunks: Array<{ offset: number; length: number }> = [];
  for (let offset = 0; offset < size; offset += chunkBytes) {
    chunks.push({ offset, length: Math.min(chunkBytes, size - offset) });
  }
  return chunks;
}

/** Synchronous picker validation; the hidden input already filters, but
 *  drag/drop or platform-specific chooser quirks can still deliver another
 *  file type. */
export function validateModelFile(file: { name: string; size: number }): string | null {
  if (file.size === 0) return "Model file is empty.";
  if (!/\.(vrm|glb)$/i.test(file.name)) {
    return "Please choose a .vrm or .glb model file.";
  }
  return null;
}

function modelName(fileName: string): string {
  return fileName.replace(/\.[^/.]+$/, "") || "model";
}

/** Upload one file in chunks. A chunk failure past the first offset restarts
 *  the file from zero; offset 0 truncates the staged file, so the retry is
 *  safe. A second failure gives up. */
async function uploadChunks(
  ctx: PluginContext,
  token: string,
  file: File,
  onProgress?: (progress: UploadProgress) => void,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let sent = 0;
    let failed = false;

    while (sent < file.size) {
      const length = Math.min(UPLOAD_CHUNK_BYTES, file.size - sent);
      const base64 = await fileToBase64(file.slice(sent, sent + length));

      try {
        await callWithRetry(
          () =>
            ctx.backend.call("vrm.import_chunk", {
              token,
              offset: sent,
              base64,
            }),
          ctx.log,
          `vrm.import_chunk@${sent}`,
        );
      } catch (e) {
        if (attempt === 1) throw e;
        failed = true;
        break;
      }

      sent += length;
      onProgress?.({ sentBytes: sent, totalBytes: file.size });
    }

    if (!failed) return;
  }
}

/** Chunked-upload a user-picked VRM/GLB and commit it into the model library. */
export async function uploadModel(
  ctx: PluginContext,
  file: File,
  onProgress?: (progress: UploadProgress) => void,
): Promise<UploadModelResult> {
  const validationError = validateModelFile(file);
  if (validationError) throw new Error(validationError);

  const name = modelName(file.name);

  const { token } = await callWithRetry(
    () => ctx.backend.call<{ token: string }>("vrm.import_begin", { name }),
    ctx.log,
    "vrm.import_begin",
  );

  await uploadChunks(ctx, token, file, onProgress);

  return callWithRetry<UploadModelResult>(
    () => ctx.backend.call<UploadModelResult>("vrm.import_commit", { token, name }),
    ctx.log,
    "vrm.import_commit",
    { timeoutMs: 60_000, retries: 3 },
  );
}
