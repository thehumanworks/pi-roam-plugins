import { int, method, obj, opt, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { swarmPlugin } from "./plugin.ts";

const count = opt(int({ min: 1, max: Number.MAX_SAFE_INTEGER }));
const limits = obj({ workers: count, parallel: count, turns: count });

export const Control = swarmPlugin.remote("limits", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { limits },
	methods: { set: method(limits) },
	ticks: { configure: { gives: ["limits", "set"] } },
});
