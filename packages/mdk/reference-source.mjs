import { createHash } from "node:crypto";

// Exact historical T2 source framing. Order is the reviewed list, not filesystem
// discovery. This pins source bytes only, not loaded JS or runtime provenance.
export function referenceSourcePin(paths, read) {
  const hash = createHash("sha256");
  for (const path of paths) {
    hash.update(path + "\0");
    hash.update(read(path));
    hash.update("\0");
  }
  return hash.digest("hex");
}
