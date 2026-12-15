const CHUNK = 0x8000;

export function arrayBufferToBase64(buffer: ArrayBufferLike): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Read a user-picked File/Blob as a BARE base64 string (no `data:` prefix) via
 *  the webview's native encoder. FileReader runs the read+encode off the JS
 *  main thread and avoids the manual chunked `btoa` loop's intermediate binary
 *  string plus the extra `file.arrayBuffer()` copy — for multi-tens-of-MB VRM
 *  models that loop froze the settings window for hundreds of ms and stacked
 *  several full-size transient strings. The result still rides the JSON IPC
 *  base64 path (`vrm.save_model`); this only removes the webview-side encode
 *  cost and copies, not the IPC transfer itself. */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("file could not be read as base64"));
        return;
      }
      // readAsDataURL yields "data:<mime>;base64,<payload>"; the base64 payload
      // contains no commas, so the first comma always ends the prefix.
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
    reader.readAsDataURL(file);
  });
}

/** Decode base64 through the webview's native decoder (a data: URL fetch).
 *  For multi-megabyte payloads (VRM models, .vrma clips) this is far faster
 *  than a JS char-by-char loop and doesn't hold the main thread for the
 *  whole decode. */
export async function base64ToArrayBuffer(base64: string): Promise<ArrayBuffer> {
  const res = await fetch(`data:application/octet-stream;base64,${base64}`);
  return res.arrayBuffer();
}

/** Sync base64 → Float32Array for baked motion tracks. registerCustom is a
 *  sync fire-and-forget call, so the async fetch decoder above isn't an
 *  option here; atob on the ~tens-of-MB blobs this sees stays fast enough. */
export function base64ToFloat32Array(base64: string): Float32Array {
  const bin = atob(base64);
  if (bin.length % 4 !== 0) return new Float32Array(0);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bin.length);
    for (let j = i; j < end; j++) bytes[j] = bin.charCodeAt(j);
  }
  return new Float32Array(bytes.buffer);
}
