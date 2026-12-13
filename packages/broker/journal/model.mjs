import { isDeepStrictEqual } from "node:util";
import { AMS_VERSION, portableSchemas } from "#aisn/ams";
import { z } from "zod";

export * from "./primitives.mjs";
import { MAX_BATCHES, digest, STREAM, EPOCH } from "./primitives.mjs";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/);
export const hex = z.string().regex(/^[0-9a-f]{64}$(?![\s\S])/);
export const registryShape = z.strictObject({ backend_id: id, namespace: id });
export const identityShape = registryShape.extend({ scope: id, task_id: id, run_id: id, start_digest: hex });
export const anchorShape = z.strictObject({ identity: identityShape, ordinal: z.int().min(0).max(MAX_BATCHES), root: hex });
export const refSchema = portableSchemas["evidence-ref"];

export function recordRef(identity, source_id, suffix, format_id, bytes, media_type = "application/json") {
  return {
    kind: "RECORD", backend_id: identity.backend_id, namespace: identity.namespace, source_id,
    opaque_id: `${identity.start_digest}.${suffix}`, content_digest: digest(bytes), format_id,
    format_version: AMS_VERSION, media_type,
  };
}

export function rangeRef(ref, first_sequence, last_sequence) {
  return {
    kind: "EVENT_RANGE", backend_id: ref.backend_id, namespace: ref.namespace, source_id: ref.source_id,
    stream_id: STREAM, epoch: EPOCH, first_sequence, last_sequence, count: last_sequence - first_sequence + 1,
    resolver_ref: ref,
  };
}

export function exactRef(left, right) { return isDeepStrictEqual(left, right); }
