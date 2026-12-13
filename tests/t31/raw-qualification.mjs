import { readFileSync } from "node:fs";
import { admitRaw, LIMITS } from "#aisn/ams";
import { checkObjectBudget } from "#aisn/ams-object-boundary";

const corpus = JSON.parse(readFileSync(new URL("../ams/raw-vectors.json", import.meta.url), "utf8"));
const bytesFor = ({ encoding, data, prefix, unit, count, suffix }) => {
  if (encoding === "repeat") return Buffer.from(prefix + unit.repeat(count) + suffix);
  if (encoding === "nested") return Buffer.from("[".repeat(count) + "0" + "]".repeat(count));
  return Buffer.from(data, encoding);
};

// Probes of the existing decoder and object boundary. The broker uses exact fixture pins.
function probe(bytes) {
  if (bytes.length > LIMITS.payloadBytes) return "REJECT";
  try {
    const decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return checkObjectBudget(decoded) ? "REJECT" : "ACCEPT";
  } catch {
    return "REJECT";
  }
}

export function qualifyRaw() {
  return corpus.map(({ id, expected, ...vector }) => {
    const bytes = bytesFor(vector);
    return { id, expected, decodedGate: probe(bytes), raw: admitRaw(bytes).status };
  });
}

export function qualifyAdditionalBounds() {
  return [
    ["ITEM_COUNT", `[${"0,".repeat(LIMITS.items)}0]`],
    ["NUMERIC_OVERFLOW", '{"n":1e999}'],
    ["ROUNDED_FRACTION", '{"n":1.0000000000000001}'],
  ].map(([id, input]) => ({ id, decodedGate: probe(Buffer.from(input)) }));
}
