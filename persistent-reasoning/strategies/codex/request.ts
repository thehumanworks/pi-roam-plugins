// Public Responses transport with the Codex client setting, not a hosted clock.
import { ASTRA, ENCRYPTED } from "../../core/astra.ts";
import { isExpired } from "../../core/budget.ts";
import { instructions } from "../../core/instructions.ts";
import { isItem, type Item } from "../../core/value.ts";

/**
 * Request-local, never a change to the selected model, credentials or transcript.
 * Pi may declare functions at the top level OR incrementally after another turn.
 * Hoist the selected clock functions into one namespace. Do not synthesize tools
 * that the host withheld, and leave previous calls/results (and their IDs) intact.
 */
export function astraRequest(payload: unknown, deadline: number, now: number): Item {
  if (!isItem(payload) || payload.model !== ASTRA || !Array.isArray(payload.input) ||
      (payload.store != null && payload.store !== false) || (payload.background != null && payload.background !== false) ||
      payload.previous_response_id != null ||
      payload.conversation != null) throw new Error("Expected a stateless GPT-6.3 Astra request.");
  if (isExpired(deadline, now)) {
    throw new Error("Persistent deadline reached.");
  }
  const reasoning = payload.reasoning;
  if (reasoning != null && (!isItem(reasoning) ||
      (reasoning.experimental != null && !isItem(reasoning.experimental)))) {
    throw new Error("Invalid Responses reasoning.");
  }
  if (isItem(reasoning) && isItem(reasoning.experimental) && reasoning.experimental.persistent != null) {
    throw new Error("Hosted persistent reasoning conflicts with Pi's clock.");
  }
  const clocks = new Map<string, Item>();
  function split(tools: unknown): unknown[] {
    if (!Array.isArray(tools)) throw new Error("Invalid tool declarations.");
    return tools.filter(tool => {
      if (!isItem(tool) || typeof tool.type !== "string") throw new Error("Invalid tool declaration.");
      if (tool.type === "clock" || (tool.type === "namespace" && tool.name === "clock")) {
        throw new Error("A clock is already configured.");
      }
      if (tool.type !== "function" || (tool.name !== "curr_time" && tool.name !== "sleep")) return true;
      clocks.set(tool.name, tool);
      return false;
    });
  }
  const tools = split(payload.tools === undefined ? [] : payload.tools);
  const input: unknown[] = [];
  for (const item of payload.input) {
    if (isItem(item) && item.type === "configuration_update") {
      throw new Error("ChatGPT sign-in does not support mid-turn configuration updates.");
    }
    if (isItem(item) && (item.type === "additional_tools" || item.type === "tool_search_output")) {
      const remaining = split(item.tools);
      if (remaining.length || item.type === "tool_search_output") input.push({ ...item, tools: remaining });
    } else input.push(item);
  }
  if (clocks.size) tools.push({
    type: "namespace", name: "clock", description: "Tools for reading and waiting on time.", tools: [...clocks.values()],
  });
  input.push({ role: "developer", content: instructions(deadline, now, clocks) });
  // Codex maps Persistent to this value, not to effort 'none' or the public
  // hosted-clock beta. The deadline and clock belong to this client.
  const include = payload.include === undefined ? [] : payload.include;
  if (!Array.isArray(include) || !include.every(value => typeof value === "string")) {
    throw new Error("Invalid Responses include list.");
  }
  return {
    ...payload, input, store: false, reasoning: { effort: "disabled" },
    include: [...new Set([...include, ENCRYPTED])],
    ...(payload.tools !== undefined || tools.length ? { tools } : {}),
  };
}
