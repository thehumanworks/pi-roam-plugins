import { join } from "node:path";
import {
	allow,
	arr,
	constant,
	contribute,
	defineFacet,
	deny,
	invalid,
	method,
	obj,
	PersonId,
	type PiRoamPrincipal,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, ServerRuntime, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BrowserShortcut, BrowserTools, SWITCHES } from "./contract.ts";
import {
	Address,
	AgentAction,
	Answer,
	Command,
	Desktop,
	Frame,
	FrameRequest,
	forScope,
	InputRequest,
	LoginRequest,
	LoginResult,
	Profile,
	SharedTab,
} from "./own.ts";
import { browserPlugin } from "./plugin.ts";
import { Profiles } from "./profiles.ts";
import { siteOf, webAddress } from "./sites.ts";
import { loginVault } from "./vault.ts";

const Switches = browserPlugin.thingValue(BrowserTools, "switches", switchesValue(SWITCHES));
const Keeper = browserPlugin.local("profiles", {
	version: 2,
	params: {},
	members: {
		profiles: arr(Profile),
		login: method(obj({ scope: str(), owner: PersonId, request: LoginRequest }), LoginResult),
		suggestions: arr(obj({ scope: str(), url: Address })),
		suggest: method(obj({ scope: str(), url: Address })),
		dismiss: method(obj({ scope: str(), url: Address })),
		command: method(obj({ scope: str(), profile: str(), command: Command })),
		input: method(obj({ scope: str(), ...InputRequest })),
		frame: method(obj({ scope: str(), ...FrameRequest }), Frame),
		act: method(obj({ session: SessionId, action: AgentAction }), Answer),
	},
});

/** Surface expected local errors without tracing the command, typed text or page images. */
async function userCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw invalid("args", error instanceof Error ? error.message : "Chrome could not complete the request.");
	}
}

export default defineFacet((host) => {
	serveToolSwitches(host, BrowserTools, SWITCHES, Switches);
	thingServer(host, BrowserShortcut, {
		implement: ({ workspace, self }) => {
			// Reuse the session pane in a chat and the standalone app everywhere else.
			const place = self.get(WorkspaceKindOf, { workspace }).kind;
			const scope = self.derive([place], ([kind]) => (kind === SessionWorkspace.name ? workspace : ""));
			return { scope: () => scope };
		},
	});
	host.serve(
		Keeper,
		(_params, self) => {
			const runtime = self.registry(ServerRuntime);
			const profiles = self.writable<Profile[]>([]);
			// A proposal never launches Chrome. Only the owner can accept the displayed address. Keep one per
			// session, bounded, in memory; don't put URLs into the pane route or broadcast them to other viewers.
			const suggestions = self.writable<{ scope: string; url: string }[]>([]);
			const dismiss = (scope: string, url: string) =>
				suggestions.set(suggestions.value.filter((s) => s.scope !== scope || s.url !== url));
			const pool = self.open(
				async () =>
					new Profiles(join(runtime.value.dataDir, "nothumanwork.browser"), (state) => profiles.set(state)).load(),
				(opened) => opened.close(),
			);
			return {
				login: loginVault(self, () => pool.value),
				profiles: self.derive([profiles], ([state]) => state),
				suggestions: self.derive([suggestions], ([state]) => state),
				suggest: async ({ scope, url }) => {
					const href = webAddress(url)?.href;
					if (!href || !siteOf(href) || href.length > 8192)
						throw invalid("args", "Propose a regular HTTP(S) page without credentials.");
					suggestions.set([
						...suggestions.value.filter((s) => s.scope !== scope).slice(-31),
						{ scope, url: href },
					]);
					return null;
				},
				dismiss: async ({ scope, url }) => {
					dismiss(scope, url);
					return null;
				},
				command: ({ scope, profile, command }) =>
					userCall(async () => {
						await pool.value.command(scope, profile, command);
						if (command.kind === "open" && command.url) dismiss(scope, command.url);
						return null;
					}),
				input: ({ scope, tab, origin, input }) =>
					userCall(async () => {
						await pool.value.current(scope).input(scope, tab, origin, input);
						return null;
					}),
				frame: ({ scope, tab, origin, previous, size }) =>
					userCall(() => pool.value.current(scope).frame(scope, tab, origin, previous, size)),
				act: ({ session, action }, ctx) => pool.value.current(session).agent(session, action, ctx.abortSignal),
			};
		},
		{ untraced: true },
	);
	// A closed pane or idle worker does not quit Chrome. Pi closing or reloading this plugin does.
	contribute(host, browserPlugin.id("keep"), (self) => void self.get(Keeper, {}));
	host.serve(
		Desktop,
		({ scope }, principal, _admitted, self) => {
			if (principal.kind !== "person") throw new Error("Only a Pi owner can open Browser.");
			const keeper = self.get(Keeper, {});
			return {
				login: (request, ctx) => keeper.login({ scope, owner: principal.person, request }, ctx),
				status: self.derive([keeper.profiles], ([state]) => forScope(state, scope)),
				proposal: self.derive([keeper.suggestions], ([state]) => state.find((s) => s.scope === scope)?.url ?? ""),
				dismiss: (args, ctx) => keeper.dismiss({ scope, ...args }, ctx),
				command: (args, ctx) => keeper.command({ scope, ...args }, ctx),
				input: (args, ctx) => keeper.input({ scope, ...args }, ctx),
				frame: (args, ctx) => keeper.frame({ scope, ...args }, ctx),
			};
		},
		{ admit: admitOwner, untraced: true },
	);
	// Workers are identified by Pi, never by a tool argument or a tab id supplied by a model.
	host.serve(
		SharedTab,
		(_params, _principal, { session }, self) => {
			const keeper = self.get(Keeper, {});
			return {
				suggest: ({ url }, ctx) => keeper.suggest({ scope: session, url }, ctx),
				act: (action, ctx) => keeper.act({ session, action }, ctx),
			};
		},
		{ admit: workerOnly, untraced: true },
	);
});

function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker" ? allow({ session: principal.session }) : deny("Browser: session workers only"),
	);
}
