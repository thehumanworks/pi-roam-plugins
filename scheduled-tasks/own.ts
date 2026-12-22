// What only this plugin's own facets share: a session's worker asks the server what follows a run that ended there.

import { method, nullable, obj, Server, SessionId } from "@earendil-works/pi-roam/v1";
import { RunId, RunNote } from "./contract.ts";
import { scheduledPlugin } from "./plugin.ts";

/** Session `session`'s runs, for its own worker. */
export const SessionRuns = scheduledPlugin.remote("session-runs", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** What follows `run` as things stand now; `null` for a run of another session, or one no longer kept. */
		after: method(obj({ run: RunId }), nullable(RunNote)),
	},
});
