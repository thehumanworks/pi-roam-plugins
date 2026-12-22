// The line under a run's answer that says what follows: its count and the next run. The worker writes it as an entry of
// its own once the agent is done, whatever the agent said. A run that answered waits for it, so it stands right under
// the answer, before anything queued starts; one that failed or was stopped gets it right after its end. The agent never
// reads it.

import {
	type Context,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { drawnInput } from "@earendil-works/pi-roam/v1/harness";
import {
	chord,
	defineExtension,
	defineTask,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	hook,
	hookTask,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { RunEntry, type RunEntryData, type RunId, type RunNote, RunNoteEntry } from "./contract.ts";
import { SessionRuns } from "./own.ts";
import { scheduledPlugin } from "./plugin.ts";

/** How long an answered run waits for the server to say what follows it. */
const ASK_MS = 10_000;

/** How many entries from a run's start are looked at: what started it comes first. */
const INPUTS = 20;

/** Writes the line after every run of a scheduled task in the session of worker `host`. */
export function noteRuns(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, scheduledPlugin.id("note-runs"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const harness = self.registry(SessionHarness);
		const Note = noteTask(session);
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: scheduledPlugin.id("note-runs"),
				tasks: [Note],
				hooks: [
					hook(GenerationTask, {
						afterRun: async ({ first }, api, context) => {
							const page = await api.entries(from(first), INPUTS, undefined, context);
							const runs = runsIn(page.items);
							return runs.length === 0 ? undefined : { tasks: runs.map((run) => hookTask(Note, run)) };
						},
						onRunEnd: async (end, api, context) => {
							if (end.kind === "answered" || end.first === undefined) return;
							const runs = runsIn((await api.entries(from(end.first), INPUTS, undefined, context)).items);
							for (const run of runs) {
								const data = await noteOf(session, run, context);
								const conversation = await harness.value?.durable.conversation(api.conversationId, context);
								if (data === null || conversation === undefined) continue;
								const entry = { kind: RunNoteEntry.kind, data };
								await conversation.submit(
									{ type: "write", requestId: `${scheduledPlugin.id("note")}:${run}`, entry },
									context,
								);
							}
						},
					}),
				],
			}),
		]);
	});
}

function from(first: EntryId) {
	return { minEntryId: first, order: "ascending" } as const;
}

/** The scheduled runs whose prompts are among `entries`. */
function runsIn(entries: readonly EntryRecord[]): RunId[] {
	return entries.flatMap((entry) => {
		if (entry.kind !== RunEntry.kind) return [];
		// Its kind types its data (this plugin's server wrote it).
		const run = (drawnInput(entry)?.data as RunEntryData | undefined)?.run;
		return run === undefined ? [] : [run];
	});
}

/** Writes the line after a run that answered, in the commit that ends the task. */
function noteTask(session: SessionId) {
	return defineTask<RunId, { phase: "note" }, null>({
		name: scheduledPlugin.id("note-run"),
		version: 1,
		initial: () => ({ phase: "note" }),
		phases: {
			note: async (task, runtime, context) => {
				const data = await noteOf(session, task.input, context);
				await runtime.commit(async (tx) => {
					if (data !== null) await tx.appendEntry(RunNoteEntry, runtime.conversationId, { data });
					return { status: "terminal", outcome: { status: "completed", result: null } };
				}, context);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}

/** What follows `run`, as the server has it now; `null`, reported, where it can't say: a run never fails for its line. */
async function noteOf(session: SessionId, run: RunId, context: Context): Promise<RunNote | null> {
	const bounded = withAbortSignal(AbortSignal.timeout(ASK_MS), context);
	try {
		return await chord(async (ctx) => (await ctx.get(SessionRuns, { session })).after({ run }, ctx), bounded);
	} catch (error) {
		if (context.abortSignal?.aborted === true) throw error;
		reportError("scheduled: what follows a run is not known", error, context);
		return null;
	}
}
