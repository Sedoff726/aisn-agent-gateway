import { z } from "zod";
import { counter, identifier } from "../primitives.js";

// A separate synthetic catalog profile. No RPC, I/O or external storage.
export const catalogInput = z.strictObject({ item_code: identifier });
export const catalogOutput = catalogInput.extend({ display_name: z.string().min(1).max(128), units_available: counter });
