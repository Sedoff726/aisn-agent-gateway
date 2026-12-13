import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

export async function resolveIndependently(request) {
  const unavailable = { authority: "UNVERIFIED", checkpoint_state: "UNKNOWN", code: "RESOLVER_UNAVAILABLE" };
  let child;
  try {
    child = fork(fileURLToPath(new URL("./reader-entry.mjs", import.meta.url)), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [], env: { TZ: "UTC" }, serialization: "advanced",
    });
  } catch { return unavailable; }
  let result;
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  child.once("message", (message) => { result = message; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
  try {
    child.send(request, (error) => { if (error) child.kill(); });
    await exited;
    return { ...(result ?? unavailable), reader_pid: child.pid };
  } finally { clearTimeout(timer); }
}
