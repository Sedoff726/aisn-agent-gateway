import { LIMITS } from "./primitives.js";
import { issue, type ValidationIssue } from "./reasons.js";

const restricted = new Set(["__proto__", "prototype", "constructor"]);
const dynamicValues = new Set(["value", "projection"]);
const surrogate = /[\ud800-\udfff]/u;

export function safeIssuePath(parts: readonly PropertyKey[]): (string | number)[] {
  const path: (string | number)[] = [];
  for (const part of parts) {
    if (typeof part === "number") {
      path.push(part);
    } else {
      if (typeof part !== "string" || !/^[a-z][a-z0-9_]{0,40}$/.test(part)) break;
      path.push(part);
      if (dynamicValues.has(part)) break;
    }
  }
  return path;
}

// Inspect ordinary JSON-shaped values without calling getters or serializing input in errors.
// The caller supplies parsed data, not objects with executable proxy traps.
export function checkObjectBudget(input: unknown): ValidationIssue | undefined {
  const pending = [{ value: input, location: [] as number[], depth: 0 }];
  let count = 0;
  let textUnits = 0;
  try {
    for (let next = pending.pop(); next; next = pending.pop()) {
      const { value, location, depth } = next;
      if (++count > LIMITS.nodes || depth > LIMITS.depth) return issue("SIZE_LIMIT", location);
      if (value === null || typeof value === "boolean") continue;
      if (typeof value === "string") {
        textUnits += value.length;
        if (textUnits > LIMITS.textUnits) return issue("SIZE_LIMIT", location);
        if (surrogate.test(value)) return issue("MALFORMED_INPUT", location);
        continue;
      }
      if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || Object.is(value, -0)) return issue("UNSAFE_RANGE", location);
        continue;
      }
      if (typeof value !== "object") return issue("MALFORMED_INPUT", location);
      const array = Array.isArray(value);
      const prototype = Object.getPrototypeOf(value);
      if (array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype) {
        return issue("UNSAFE_FIELD", location);
      }
      const keys = Reflect.ownKeys(value);
      const length = array ? Object.getOwnPropertyDescriptor(value, "length")?.value : undefined;
      if (array && (!Number.isSafeInteger(length) || length > LIMITS.items)) return issue("SIZE_LIMIT", location);
      if (keys.length > LIMITS.fields + (array ? 1 : 0)) return issue("SIZE_LIMIT", location);
      if (array && keys.length !== length + 1) return issue("UNSAFE_FIELD", location);
      for (let index = keys.length - 1; index >= 0; index--) {
        const key = keys[index]!;
        if (array && key === "length") continue;
        const field = [...location, index];
        if (typeof key !== "string" || restricted.has(key) || key.length > 128 || surrogate.test(key) ||
            (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length))) {
          return issue("UNSAFE_FIELD", field);
        }
        textUnits += key.length;
        if (textUnits > LIMITS.textUnits) return issue("SIZE_LIMIT", field);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
          return issue("UNSAFE_FIELD", field);
        }
        pending.push({ value: descriptor.value, location: field, depth: depth + 1 });
      }
    }
    return undefined;
  } catch {
    return issue("UNSAFE_FIELD", []);
  }
}
