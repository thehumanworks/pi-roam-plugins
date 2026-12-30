// Two distinct contracts. A session worker cannot reach the owner's controls, frames or tab list.
import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { browserPlugin } from "./plugin.ts";

const TabId = str({ min: 1, max: 128 });
export const Address = str({ min: 1, max: 8192 });
const Tab = obj({ id: TabId, title: str(), url: str() });
export type Tab = Static<typeof Tab>;
export const MAIN = "Default";
export const TEMP = "Temporary";
const ProfileName = str({ min: 1, max: 40 });
const Grant = obj({ origin: str(), expires: int() });
export type Grant = Static<typeof Grant>;
const Seat = obj({ scope: str(), selected: str(), grant: union([Grant, nul()]), paused: bool() });
export type Seat = Static<typeof Seat>;
export const Profile = obj({ name: str(), running: bool(), tabs: arr(Tab), seats: arr(Seat) });
export type Profile = Static<typeof Profile>;
export const Status = obj({
	profiles: arr(str()),
	profile: str(),
	running: bool(),
	tabs: arr(Tab),
	selected: str(),
	grant: union([Grant, nul()]),
	paused: bool(),
	busy: arr(str()),
});
export type Status = Static<typeof Status>;

/** A blank scope is the standalone app. Other scopes are the session whose pane the owner opened. */
export function forScope(profiles: readonly Profile[], scope: string): Status {
	const current =
		profiles.find((p) => p.seats.some((s) => s.scope === scope)) ?? profiles.find((p) => p.name === MAIN);
	const seat = current?.seats.find((s) => s.scope === scope);
	return {
		profiles: profiles.filter((p) => p.name !== TEMP).map((p) => p.name),
		profile: current?.name ?? MAIN,
		running: !!current?.running,
		tabs: current?.tabs ?? [],
		selected: seat?.selected ?? "",
		grant: seat?.grant ?? null,
		paused: !!seat?.paused,
		busy: current?.seats.filter((s) => s.scope !== scope && s.grant).map((s) => s.selected) ?? [],
	};
}

export const Command = union([
	obj({ kind: oneOf("create", "switch"), name: ProfileName }),
	obj({ kind: lit("temporary") }),
	obj({ kind: lit("open"), url: opt(Address) }),
	obj({ kind: lit("go"), tab: TabId, url: Address }),
	obj({ kind: oneOf("select", "revoke", "close", "reload", "back", "forward"), tab: TabId }),
	obj({ kind: lit("share"), tab: TabId, origin: str({ max: 8192 }) }),
	obj({ kind: oneOf("stop", "quit") }),
]);
export type Command = Static<typeof Command>;
const Ratio = num({ min: 0, max: 1 });
export const Input = union([
	obj({ kind: oneOf("click", "move"), x: Ratio, y: Ratio }),
	obj({ kind: lit("wheel"), x: Ratio, y: Ratio, delta: num({ min: -2000, max: 2000 }) }),
	obj({ kind: lit("text"), text: str({ min: 1, max: 8192 }) }),
	obj({
		kind: lit("key"),
		key: oneOf("Backspace", "Enter", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete"),
	}),
]);
export type Input = Static<typeof Input>;
export const Size = obj({
	width: int({ min: 1, max: 1920 }),
	height: int({ min: 1, max: 1440 }),
	scale: opt(num({ min: 1, max: 2 })),
});
export type Size = Static<typeof Size>;
export const InputRequest = { tab: TabId, origin: Address, input: Input };
export const FrameRequest = { tab: TabId, origin: Address, previous: str({ max: 64 }), size: opt(Size) };
export const Frame = obj({ version: str(), jpeg: opt(str()) });
// The only way in for login details is the owner's explicit save. No read-back method.
export const LoginRequest = obj({
	profile: ProfileName,
	tab: TabId,
	origin: str({ min: 1, max: 2048 }),
	action: union([
		obj({ kind: oneOf("check", "fill", "forget") }),
		obj({ kind: lit("save"), username: str({ min: 1, max: 512 }), password: str({ min: 1, max: 4096 }) }),
	]),
});
export type LoginRequest = Static<typeof LoginRequest>;
export const LoginResult = oneOf("empty", "saved", "filled", "shared", "unsafe", "noForm", "vaultError");
export type LoginResult = Static<typeof LoginResult>;
export const OwnerMethods = {
	login: method(LoginRequest, LoginResult),
	dismiss: method(obj({ url: Address })),
	command: method(obj({ profile: ProfileName, command: Command })),
	input: method(obj(InputRequest)),
	frame: method(obj(FrameRequest), Frame),
};
export const Desktop = browserPlugin.remote("desktop", {
	version: 2,
	params: { scope: str({ max: 128 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { status: Status, proposal: str() },
	methods: OwnerMethods,
});

export const Ref = str({ min: 1, max: 64 });
export const Navigate = { url: Address };
export const Fill = { ref: Ref, text: str({ max: 4000 }), submit: opt(bool()) };
export const Scroll = { direction: oneOf("up", "down") };
export const AgentAction = union([
	obj({ kind: lit("read") }),
	obj({ kind: lit("navigate"), ...Navigate }),
	obj({ kind: lit("click"), ref: Ref }),
	obj({ kind: lit("fill"), ...Fill }),
	obj({ kind: lit("scroll"), ...Scroll }),
]);
export type AgentAction = Static<typeof AgentAction>;
export const Answer = union([
	obj({
		kind: lit("page"),
		title: str(),
		url: str(),
		text: str(),
		controls: arr(obj({ ref: str(), role: str(), label: str() })),
	}),
	obj({ kind: lit("done") }),
	obj({ kind: oneOf("manual", "retry"), message: str() }),
]);
export type Answer = Static<typeof Answer>;
export const SharedTab = browserPlugin.remote("shared-tab", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: { suggest: method(obj(Navigate)), act: method(AgentAction, Answer) },
});
