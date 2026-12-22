// What the page holds of the switch (`KeepAwake`), on the server, for owners only: it is about the owner's own computer.
// Data only: every facet imports it.

import { bool, lit, method, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { awakePlugin } from "./plugin.ts";

/** Whether the computer is kept awake now; `failed` says why not, while it is tried again. */
export const AwakeStatus = union([
	obj({ kind: lit("off") }),
	obj({ kind: lit("starting") }),
	obj({ kind: lit("on") }),
	obj({ kind: lit("unsupported"), platform: str() }),
	obj({ kind: lit("failed"), why: str() }),
]);

/** Whether the computer is kept awake now (see `AwakeStatus`). */
export type AwakeStatus = Static<typeof AwakeStatus>;

/** The switch as chosen (`enabled`, kept across restarts) and what came of it (`status`). */
export const KeepAwake = awakePlugin.remote("keep-awake", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { enabled: bool(), status: AwakeStatus },
	methods: { setEnabled: method(obj({ enabled: bool() })) },
});
