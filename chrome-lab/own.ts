import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { lab } from "./plugin.ts";

export const DEMO = "http://127.0.0.1:8765";
export const DISPLAY = lab.route("display");
const Id = str({ min: 1, max: 64 });
export const Scope = str({ max: 128 });
export const State = obj({
	occupied: bool(),
	// No URLs, titles, pixels or typed input. Only the attached owner can approve the current offer.
	phase: oneOf("idle", "pending", "shared"),
	offer: str(),
	expires: int(),
});
export type State = Static<typeof State>;
export const Decide = obj({ viewer: Id, offer: Id, allow: bool() });
export const Screen = lab.remote("screen", {
	version: 1,
	hostAddress: () => Server(),
	params: { scope: Scope },
	admission: obj({}),
	state: { status: State },
	methods: { attach: method(obj({}), union([obj({ url: str(), viewer: Id }), nul()])), decide: method(Decide) },
});

export const Fill = { ref: Id, text: str({ max: 120 }) };
export const Click = { ref: Id };
export const Scroll = { direction: oneOf("up", "down") };
export const Action = union([
	obj({ kind: lit("read") }),
	obj({ kind: lit("click"), ...Click }),
	obj({ kind: lit("fill"), ...Fill }),
	obj({ kind: lit("scroll"), ...Scroll }),
]);
export type Action = Static<typeof Action>;
export const Answer = union([
	obj({
		kind: lit("page"),
		text: str({ max: 12000 }),
		controls: arr(obj({ ref: Id, label: str({ max: 160 }), role: oneOf("button", "textbox") }), { max: 64 }),
	}),
	obj({ kind: oneOf("done", "manual", "retry") }),
]);
export type Answer = Static<typeof Answer>;
export const Agent = lab.remote("demo", {
	version: 1,
	hostAddress: () => Server(),
	params: {},
	admission: obj({ session: SessionId }),
	state: {},
	methods: { act: method(Action, Answer) },
});
