import {
	type Context,
	constant,
	deny,
	type FacetHost,
	type FollowObserver,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type Cursor,
	GenerationTask,
	type HookApi,
	hook,
	LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { swarmPrompt } from "../core/commands.ts";
import type { Engine, Limits } from "../core/types.ts";
import { Control } from "../own.ts";

async function latestInput(api: HookApi, ctx: Context) {
	const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
	if (!run?.first) return;
	// Avoid scanning tool rounds on every request of the usual single-input run.
	if (run.inputs.length === 1) {
		const first = await api.entry(run.first, ctx);
		if (first?.kind === INPUT_ENTRY) return first;
	}
	// Steers can arrive after a tool round. Stop at the newest input in this
	// run, even when that input came from a plugin.
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ minEntryId: run.first }, 16, cursor, ctx);
		const entry = page.items.find((item) => item.model?.[0]?.role === "user");
		if (entry) return entry;
		cursor = page.next;
	} while (cursor);
}

// The prompt plugin owns SlashRewrites. Expand just the person's words for this
// request, leaving the transcript, sender, chat digest and mention expansions intact.
const command = /^\/swarm(?:\s+|$)/;
export const swarmHook = hook(GenerationTask, {
	async beforeRequest({ messages }, api, ctx) {
		const latest = messages.findLast((message) => message.role === "user");
		if (
			!latest ||
			typeof latest.content === "string" ||
			!latest.content.some((part) => part.type === "text" && command.test(part.text))
		)
			return;
		const entry = await latestInput(api, ctx);
		if (
			entry?.kind !== INPUT_ENTRY ||
			inputAuthor(entry)?.kind !== "person" ||
			entry.model?.[0]?.timestamp !== latest.timestamp
		)
			return;
		const [said] = saidParts(latest.content, entry);
		if (said?.type !== "text" || !command.test(said.text)) return;
		if (!(await api.agent(ctx)).tools.some((tool) => tool.name === "swarm_start")) return;
		const text = swarmPrompt(said.text.replace(command, ""));
		const content = latest.content.map((part) => (part === said ? { ...said, text } : part));
		return { messages: messages.map((message) => (message === latest ? { ...latest, content } : message)) };
	},
});

export function registerControls(host: FacetHost<PiRoamPrincipal>, current: () => Engine | undefined) {
	const admit = admitBySessionAccess(Control);
	const observers = new Set<FollowObserver<Limits>>();
	function engine() {
		const active = current();
		if (!active) throw invalid("args", "Swarm is unavailable.");
		return active;
	}
	host.serve(
		Control,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			self.retryOn(harness);
			return {
				limits: () =>
					self.follow(harness, async (open: OpenHarness, observer, ctx) => {
						const value = await engine().limits(open.durable, ctx);
						observers.add(observer);
						return { value, detach: () => observers.delete(observer) };
					}),
				set: async (limits, ctx) => {
					const open = await until(harness, (h) => h !== undefined, ctx);
					if (!open || open.closing) throw invalid("args", "Session is closing.");
					const value = await engine().limits(open.durable, ctx, limits);
					for (const observer of observers) {
						observer.advance({ kind: "value", value, retired: false, ops: [["r", value]] }, ctx);
					}
					return null;
				},
			};
		},
		{
			admit: (params, principal, self) =>
				principal.kind === "person"
					? admit(params, principal, self)
					: constant(deny("Only people can configure swarm limits.")),
		},
	);
}
