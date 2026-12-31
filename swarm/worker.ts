import { contribute, defineFacet, forbidden, until, withTicks } from "@earendil-works/pi-roam/v1";
import { AgentTools, conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { SubagentToolsKind } from "@earendil-works/pi-roam/v1/subagents";
import * as d from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	HarnessPlugins,
	type HeldThing,
	HeldThings,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { createEngine } from "./core/engine.ts";
import type { Engine } from "./core/types.ts";
import { swarmPlugin } from "./plugin.ts";
import { registerControls, swarmHook } from "./roam/controls-worker.ts";
import { swarmTools } from "./roam/worker-tools.ts";

type Held = HeldThing<typeof SubagentToolsKind>;

export default defineFacet((host) => {
	let engine: Engine | undefined;
	registerControls(host, () => engine);
	contribute(host, swarmPlugin.id("integration"), (self) => {
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const holding = self.registry(HeldThings);
		// The native plugin alone supplies the kind's thingHarness part. Follow that slot so a
		// missing plugin, an override or a lost grant affects both sets of tools together.
		const nearest = () => holding.value?.things.get(SubagentToolsKind.name)?.at(-1) as Held | undefined;
		// Recheck the live grant even for calls already offered and workers resuming after a restart.
		function granted(held: Held | undefined) {
			const use =
				held?.ref.state.value.kind === "live" && held === nearest() ? withTicks(held.ref, "use") : undefined;
			const open = harness.value;
			if (!use?.enabled.value || !open?.objects || open.closing)
				throw forbidden("Swarm requires enabled subagent tools and permission to use them.");
			return open;
		}
		function spawner() {
			const objects = granted(nearest()).objects;
			const agent = objects && withTicks(objects.agent, "spawn");
			if (!agent) throw forbidden("The session does not allow spawning subagents.");
			return agent;
		}
		const current = createEngine(d, {
			async prepare({ conversation, name, runId }, ctx) {
				const open = harness.value;
				if (!open) throw new Error("Swarm requires a session.");
				await open.ready(ctx);
				const key = conversationKey(conversation);
				const label = `swarm-${runId}/${key} ${name}`.slice(0, 200).toWellFormed();
				const known = settings.value;
				if (!known?.known || known.ended) throw new Error("Swarm requires a live session.");
				const row = known.conversations.get(key);
				// Registration and Durable admission are separate commits. A replay reuses only this exact row.
				if (!row?.name) {
					await d.chord((call) => spawner().addAgent({ conversation: key, name: label }, call), ctx);
				}
				await until(
					settings,
					(now) =>
						now === null ||
						now?.ended === true ||
						(now?.known === true && now.conversations.get(key)?.name !== undefined),
					ctx,
				);
				await open.ready(ctx);
				// An existing registration is not proof that admission is still authorized.
				spawner();
				const applied = settings.value;
				const registration = applied?.known && !applied.ended ? applied.conversations.get(key) : undefined;
				if (registration?.name !== label || registration.archived)
					throw new Error("Swarm worker registration is unavailable.");
			},
			input(parent, text) {
				const conversation = conversationKey(parent);
				const known = settings.value;
				const main = known?.known && conversation === known.main;
				return inputDraft(
					{ kind: "conversation", conversation, name: "main", ...(main ? { main: true } : {}) },
					text,
					[],
				);
			},
		});
		engine = current;
		self.contribute(HarnessPlugins, [
			current.extension,
			d.defineExtension({ name: swarmPlugin.id("commands"), hooks: [swarmHook] }),
		]);
		thingHarness(self, AgentTools, () => {
			const held = nearest();
			const use = held?.granted.has("use") ? withTicks(held.ref, "use") : undefined;
			if (!use) return {};
			return {
				again: againWhen([use.enabled], (enabled) => enabled),
				tools: use.enabled.value ? swarmTools(current, () => granted(held).durable) : [],
			};
		});
	});
});
