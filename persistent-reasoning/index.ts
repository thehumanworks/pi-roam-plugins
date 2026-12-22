import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { register } from "./cli/hooks.ts";

export { register };

export default function persistentReasoning(pi: ExtensionAPI) {
  register(pi, Date.now);
}
