// Keep awake on the server: the switch as the owner chose it, stored, and the operating system's inhibitor
// (`inhibitor.ts`) running while it is on. `AwakeKeeper` lives as long as the server, so the computer stays awake with
// no page open; what the page holds (`KeepAwake`) only reads it, for owners.

import {
	bool,
	type Context,
	defineFacet,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	reportError,
	sleep,
	untilAborted,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { AwakeStatus, KeepAwake } from "./contract.ts";
import { inhibitorFor, runInhibitor } from "./inhibitor.ts";
import { awakePlugin } from "./plugin.ts";

/** Whether the owner wants the computer kept awake: off until they say so. */
const Settings = awakePlugin.document("settings", {
	schema: obj({ enabled: bool() }),
	version: 1,
	initial: () => ({ enabled: false }),
	persist: true,
	// One small value that rarely changes: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
});

/** The switch and what came of it, for this plugin's server code. */
const AwakeKeeper = awakePlugin.local("keeper", {
	version: 1,
	params: {},
	members: { enabled: bool(), status: AwakeStatus, setEnabled: method(obj({ enabled: bool() })) },
});

/** The first and the longest wait before the inhibitor is run again after it ended by itself. */
const RETRY_MS = { first: 1_000, most: 60_000 };

export default defineFacet((host) => {
	serveKeeper(host);
	host.serve(
		KeepAwake,
		(_params, _principal, _admitted, self) => {
			const keeper = self.get(AwakeKeeper, {});
			return {
				enabled: keeper.enabled,
				status: keeper.status,
				setEnabled: ({ enabled }, ctx) => keeper.setEnabled({ enabled }, ctx),
			};
		},
		{ admit: admitOwner },
	);
});

/** Serves `AwakeKeeper` on `host`. */
function serveKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AwakeKeeper, (_params, self) => {
		const settings = self.document(Settings);
		const enabled = self.derive([settings], ([value]) => value.enabled);
		const status = self.writable<AwakeStatus>({ kind: "off" });
		self.onLive(async (ctx) => {
			let keeping: { readonly cancel: () => void } | undefined;
			const follow = (on: boolean) => {
				keeping?.cancel();
				keeping = undefined;
				if (!on) return status.set({ kind: "off" });
				const { context, cancel } = withCancel(ctx);
				keeping = { cancel };
				// A status of a run that was turned off meanwhile never replaces the newer one's.
				const say = (now: AwakeStatus) => {
					if (context.abortSignal?.aborted !== true) status.set(now);
				};
				void keepAwake(say, context).catch((error: unknown) => {
					if (context.abortSignal?.aborted !== true) reportError("keep-awake: stopped", error, ctx);
				});
			};
			const watch = await enabled.watch(ctx);
			try {
				watch.start(async () => follow(enabled.value));
				follow(enabled.value);
				await untilAborted(ctx);
			} finally {
				keeping?.cancel();
				await watch.stop();
			}
		});
		return {
			enabled,
			status: self.derive([status], ([now]) => now),
			setEnabled: ({ enabled: on }, ctx) =>
				self.tx(async (tx) => {
					(await tx.draft(settings)).enabled = on;
					return null;
				}, ctx),
		};
	});
}

/** Keeps the computer awake until `context` aborts, running the inhibitor again when it ends by itself. */
async function keepAwake(say: (status: AwakeStatus) => void, context: Context): Promise<void> {
	const command = inhibitorFor(process.platform, process.pid);
	if (command === undefined) return say({ kind: "unsupported", platform: process.platform });
	const signal = context.abortSignal;
	if (signal === undefined) throw new Error("keep-awake: a run without an end");
	say({ kind: "starting" });
	for (let wait = RETRY_MS.first; ; wait = Math.min(wait * 2, RETRY_MS.most)) {
		const why = await runInhibitor(command, () => say({ kind: "on" }), signal);
		if (signal.aborted) return;
		say({ kind: "failed", why });
		await sleep(wait, context);
	}
}
