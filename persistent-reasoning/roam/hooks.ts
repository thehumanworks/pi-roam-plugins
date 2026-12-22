import { type Context } from "@earendil-works/pi-roam/v1";
import { GenerationTask, LiveDoc, hook, type Harness, type HookApi } from "@earendil-works/pi-roam/v1/worker";
import { ASTRA, isAstraEndpoint } from "../core/astra.ts";
import { activeDeadline, isExpired } from "../core/budget.ts";
import { astraRequest } from "../strategies/codex/request.ts";
import { CLOCK_DESCRIPTIONS } from "./clock.ts";
import { begin, ModeDoc } from "./session.ts";

type Sources = {
  harness(): Harness | undefined;
  approved(provider: string): boolean;
};

export function persistentHook({ harness, approved }: Sources) {
  // Durable reports and skips an ordinary throwing hook. Abort the generation
  // itself instead; its own context is cancelled as the abort commits.
  async function refuse(h: Harness, api: HookApi, ctx: Context, error: unknown) {
    const issue = error instanceof Error ? error.message : "Persistent request refused.";
    try {
      await h.commit(async tx => {
        const mode = await tx.doc(ModeDoc);
        if (mode.conversation === api.conversationId) mode.issue = issue;
      }, ctx);
    } finally {
      await h.abortTask(api.taskId, ctx);
    }
  }

  return hook(GenerationTask, {
    async beforeRequest({ messages }, api, ctx) {
      const h = harness();
      if (!h) return;
      try {
        const mode = await api.snapshot(ModeDoc, ctx);
        if (mode?.provider && mode.conversation === api.conversationId) {
          // Check before resolving a new provider; some adapters have no payload hook.
          const agent = await api.agent(ctx);
          if (agent.model?.provider !== mode.provider || agent.model.modelId !== ASTRA ||
              !approved(mode.provider)) {
            throw new Error("Select Astra with the original ChatGPT sign-in or turn Persistent off.");
          }
          const selected = api.models.getModel(mode.provider, ASTRA);
          if (!selected || !isAstraEndpoint(selected)) throw new Error("Select the official OpenAI Responses endpoint.");
          for (const [name, description] of Object.entries(CLOCK_DESCRIPTIONS)) {
            if (!agent.tools.some(tool => tool.name === name && tool.description === description)) {
              throw new Error("Persistent clock is unavailable or conflicts with another tool.");
            }
          }
          // Anchor the budget before provider work. A resumed run must be
          // rejected here if expired, not only later in the payload callback.
          const deadline = await begin(h, api.conversationId, mode.provider, api.now(), ctx);
          if (isExpired(deadline, api.now())) throw new Error("Persistent deadline reached.");
          return;
        }
        // Pi replays previous additions even after it announces removals. Never
        // re-offer our tools after disabling the switch or in another conversation.
        const keep = (tool: { name: string; description: string }) =>
          !((tool.name === "sleep" || tool.name === "curr_time") &&
            tool.description === CLOCK_DESCRIPTIONS[tool.name]);
        if (messages.some(m => m.role === "system" && m.toolsAdded?.some(t => !keep(t)))) {
          const hidden = new Set<string>();
          return { messages: messages.map(m => {
            if (m.role !== "system") return m;
            const toolsRemoved = m.toolsRemoved?.filter(tool => !hidden.delete(tool.name));
            const toolsAdded = m.toolsAdded?.filter(tool => {
              if (keep(tool)) return true;
              hidden.add(tool.name);
              return false;
            });
            return { ...m, toolsRemoved, toolsAdded };
          }) };
        }
      } catch (error) {
        ctx.abortSignal?.throwIfAborted();
        await refuse(h, api, ctx, error);
      }
    },
    async beforeProviderRequest({ model, payload }, api, ctx) {
      const h = harness();
      if (!h) return;
      try {
        const mode = await api.snapshot(ModeDoc, ctx);
        if (!mode?.provider || mode.conversation !== api.conversationId) return;
        if (model.provider !== mode.provider || !isAstraEndpoint(model) || !approved(mode.provider)) {
          throw new Error("Select GPT-6.3 Astra with the original ChatGPT sign-in or turn Persistent off.");
        }
        const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
        const deadline = activeDeadline(mode, live?.run?.first);
        if (!deadline || live?.run?.taskId !== api.taskId) throw new Error("No active persistent turn.");
        const request = astraRequest(payload, deadline, api.now());
        const tools = request.tools;
        if (!Array.isArray(tools) || !tools.some(t => t?.type === "namespace" && t.name === "clock" && t.tools.length === 2)) {
          throw new Error("Persistent clock tools unavailable. Turn Persistent off and on to retry.");
        }
        if (!approved(mode.provider)) throw new Error("ChatGPT sign-in changed.");
        return { payload: request };
      } catch (error) {
        ctx.abortSignal?.throwIfAborted();
        await refuse(h, api, ctx, error);
        return;
      }
    },
  });
}
