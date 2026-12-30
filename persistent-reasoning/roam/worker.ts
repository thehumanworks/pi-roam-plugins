// Pi Roam adapter. Authentication, durable generation and normal Stop stay with Pi.
import { contribute, defineFacet, invalid, type TableItem, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, defineExtension, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import {
  againAll, againWhen, HarnessPlugins, type InterfaceHeld, type OpenHarness,
  SessionHarness, SessionSettings, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Control, signedInWithChatGPT, type Status } from "../own.ts";
import { persistentPlugin } from "../plugin.ts";
import { ASTRA } from "../core/astra.ts";
import { clockTools } from "./clock.ts";
import { persistentHook } from "./hooks.ts";
import { activeDeadline } from "../core/budget.ts";
import { empty, ModeDoc, setMode, type Mode } from "./session.ts";

type ViewState = { mode: Mode; eligible: boolean; conversation: number };
const initial: ViewState = { mode: empty(), eligible: false, conversation: 0 };
const View = persistentPlugin.registry<ViewState, ViewState>("status", { version: 2 });

function selection(settings: SessionSettings | undefined | null) {
  if (!settings?.known || settings.ended) return;
  return settings.conversations.get(settings.main)?.model ?? settings.model;
}

export default defineFacet(host => {
  host.serve(View, { compose: (table: readonly TableItem<ViewState>[]) => table[0]?.value ?? initial });
  contribute(host, persistentPlugin.id("integration"), self => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    self.retryOn(harness);
    const providers = self.writable<string[]>([]);
    let held: readonly InterfaceHeld<typeof ModelProvider>[] = [];
    const authorized = (p: InterfaceHeld<typeof ModelProvider>) =>
      p.kind === "pi.providers.openai" && p.granted.has("use") && signedInWithChatGPT(p.ref.info.value);
    const approved = (id: string) => {
      const choice = selection(settings.value);
      return choice?.model === ASTRA && choice.provider === id &&
        held.some(p => p.thing === id && authorized(p));
    };
    const mode = self.follow(harness, async (open: OpenHarness, observer, ctx) => {
      const h = open.durable;
      const existing = await h.observeDoc(ModeDoc, observer, ctx);
      if (existing) return existing;
      await h.commit(async tx => { await tx.doc(ModeDoc); }, ctx);
      return (await h.observeDoc(ModeDoc, observer, ctx))!;
    });
    const view = self.derive([mode, settings, providers], ([saved, session, ids]): ViewState => {
      const choice = selection(session);
      const state = saved ?? empty();
      return {
        conversation: session?.known ? conversationId(session.main) : 0,
        eligible: choice?.model === ASTRA && ids.includes(choice.provider) &&
          (!state.provider || state.provider === choice.provider),
        mode: state,
      };
    });
    self.contribute(View, view);
    const clocks = clockTools(approved);
    thingHarness(self, ModelProvider, things => {
      held = things;
      const ready = things.filter(authorized).map(p => String(p.thing));
      return {
        effect: async () => { providers.set(ready); },
        tools: mode.value?.provider ? clocks : [],
        again: againAll(
          againWhen([mode], m => m?.provider),
          againWhen(things.map(p => p.ref.info), info => info.method + ":" + info.status),
        ),
      };
    });
    self.contribute(HarnessPlugins, [defineExtension({
      name: persistentPlugin.id("guard"),
      hooks: [persistentHook({ harness: () => harness.value?.durable, approved })],
    })]);
  });

  host.serve(Control, (params, principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const view = self.registry(View);
    const conversation = conversationId(params.conversation);
    self.retryOn(harness);
    // Follow the same authoritative state as Stop, only while a composer
    // observes this control. A dead worker need not run a final callback.
    const live = self.follow(harness, async (open: OpenHarness, observer, ctx) =>
      await open.durable.observeDoc(LiveDoc, conversation, observer, ctx) ?? { value: null, detach() {} });
    return {
      status: () => self.derive([view, live], ([state, current]): Status => {
        const main = state.conversation === conversation;
        const enabled = main && !!state.mode.provider && state.mode.conversation === conversation;
        return {
          conversation: state.conversation, eligible: main && state.eligible, enabled,
          deadline: enabled ? activeDeadline(state.mode, current?.run?.first) : 0,
          issue: enabled ? state.mode.issue : "",
        };
      }),
      set: async ({ enabled, provider }, ctx) => {
        const open = await until(harness, h => h !== undefined, ctx);
        // On the very first send, the worker can still be loading its provider grants.
        if (enabled && provider !== undefined) await open?.ready(ctx);
        const here = settings.value;
        const choice = selection(here);
        if (principal?.kind !== "person" || !open || !here?.known || conversationId(here.main) !== conversation ||
            (enabled && (!choice || !view.value.eligible || (provider !== undefined && provider !== choice.provider)))) {
          throw invalid("args", "Select GPT-6.3 Astra with Sign in with ChatGPT.");
        }
        await setMode(open.durable, conversation, enabled ? choice!.provider : "", ctx);
        return null;
      },
    };
  }, { admit: admitBySessionAccess(Control) });
});
