import {
	allow,
	bool,
	constant,
	defineFacet,
	deny,
	invalid,
	method,
	obj,
	PersonId,
	SessionId,
	SignInId,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { abortWhenLost, admitOwner, Http, newToken } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { admits, controls, Seat, type Ticket } from "./access.ts";
import { LabTools, SWITCHES } from "./contract.ts";
import { available, manual } from "./lease.ts";
import { Action, Agent, Answer, Decide, DISPLAY, Scope, Screen, State } from "./own.ts";
import { lab } from "./plugin.ts";
import { connect, running } from "./stream.ts";

const Switches = lab.thingValue(LabTools, "switches", switchesValue(SWITCHES));
// Pi closes its normal links on sign-out. A plugin display socket has its own
// lifetime, so follow the specific sign-in until it is removed. Never expose
// the owner's other sign-ins to the page or the worker.
const SignedIn = lab.local("signed-in", {
	version: 1,
	params: { person: PersonId, signIn: SignInId },
	members: { valid: bool() },
});
const Controller = lab.local("controller", {
	version: 1,
	params: {},
	members: {
		current: obj({ scope: Scope, person: str(), state: State }),
		ticket: method(Seat, str()),
		decide: method(obj({ seat: Seat, request: Decide })),
		act: method(obj({ session: SessionId, action: Action }), Answer),
	},
});
const busy = { ...available, occupied: true };

export default defineFacet((host) => {
	serveToolSwitches(host, LabTools, SWITCHES, Switches);
	host.serve(
		SignedIn,
		({ person, signIn }, self) => {
			const rows = self.liveQuery(self.get(SignIns, {}).rows.ofPersonByLastUse, { person }, { first: 256 });
			return { valid: self.derive([rows], ([page]) => page.rows.some((r) => r.signIn === signIn)) };
		},
		{ untraced: true },
	);
	host.serve(
		Controller,
		(_params, self) => {
			const free = { scope: "", person: "", state: available };
			const current = self.writable(free);
			let ticket: Ticket | undefined;
			let active: { viewer: string; seat: Seat; stream: ReturnType<typeof connect> } | undefined;
			let disposed = false;
			self.open(
				async () => true,
				() => {
					disposed = true;
					ticket = undefined;
					active?.stream.close();
				},
			);
			// Same single-use, sign-in-bound socket mechanism as Pi Terminals. Check owner admission
			// again at upgrade and follow it for the entire connection, not just at URL issuance.
			self.contribute(Http, {
				maxPayload: 64 * 1024,
				sockets: {
					[`${DISPLAY}/:viewer`]: async (socket, request, ctx) => {
						const principal = ctx.principal;
						const viewer = request.params.viewer;
						const pending = ticket;
						if (disposed || active || !viewer || !pending || !admits(pending, viewer, principal)) {
							socket.close(4403, "Unavailable");
							return;
						}
						const { scope, person, signIn } = pending.seat;
						const screen = await ctx.get(Screen, { scope }).catch(() => undefined);
						const signedIn = await ctx.get(SignedIn, { person, signIn }).catch(() => undefined);
						// Recheck after both awaits: an expired or superseded ticket is never redeemable.
						if (
							!screen ||
							!signedIn?.valid.value ||
							disposed ||
							active ||
							ticket !== pending ||
							Date.now() >= pending.deadline ||
							ctx.abortSignal?.aborted ||
							socket.readyState !== socket.OPEN
						) {
							socket.close(4403, "Unavailable");
							return;
						}
						ticket = undefined;
						const lost = new AbortController();
						abortWhenLost(screen, "status", lost, ctx);
						const revoke = () => lost.abort();
						void until(signedIn.valid, (value) => !value, ctx).then(revoke, revoke);
						const publish = (state: State) => {
							if (!disposed) current.set({ scope, person, state });
						};
						const stream = connect(socket, scope, publish, () => {
							lost.abort();
							active = undefined;
							if (!disposed) current.set(free);
						});
						active = { viewer, seat: pending.seat, stream };
						lost.signal.addEventListener("abort", stream.close, { once: true });
						ctx.abortSignal?.addEventListener("abort", stream.close, { once: true });
						publish(busy);
					},
				},
			});
			return {
				current: self.derive([current], ([s]) => s),
				ticket: async (seat) => {
					if (disposed || active) throw invalid("args", "Disconnect the other Chrome Lab viewer first.");
					const viewer = newToken(20);
					ticket = { seat, viewer, deadline: Date.now() + 30000 };
					return viewer;
				},
				decide: async ({ seat, request }) => {
					if (
						!active ||
						!controls(active, request.viewer, seat) ||
						!active.stream.lease.decide(request.offer, request.allow)
					)
						throw invalid("args", "Offer ended. Share the demo tab again.");
					return null;
				},
				act: async ({ session, action }, ctx) =>
					active?.stream.lease.act(session, action, ctx.abortSignal) ?? manual,
			};
		},
		{ untraced: true },
	);
	host.serve(
		Screen,
		({ scope }, principal, _admitted, self) => {
			if (principal.kind !== "person") throw new Error("Only an owner can open Chrome Lab.");
			const { person } = principal;
			const controller = self.get(Controller, {});
			const signIns = self.get(SignIns, {});
			return {
				status: self.derive([controller.current], ([c]) =>
					c.person === person && c.scope === scope ? c.state : c.state.occupied ? busy : available,
				),
				attach: async (_, ctx) => {
					const caller = ctx.principal;
					if (caller?.kind !== "person" || !caller.signIn) throw invalid("args", "Sign in to Pi first.");
					if (!(await running())) return null;
					const signIn = caller.signIn;
					const viewer = await controller.ticket({ scope, person, signIn }, ctx);
					const { url } = await signIns.urlToken({ signIn, path: `${DISPLAY}/${viewer}` }, ctx);
					return { url, viewer };
				},
				decide: async (request, ctx) => {
					const caller = ctx.principal;
					if (caller?.kind !== "person" || !caller.signIn) throw invalid("args", "Sign in to Pi first.");
					return controller.decide({ seat: { scope, person, signIn: caller.signIn }, request }, ctx);
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
	host.serve(
		Agent,
		(_params, _principal, { session }, self) => {
			const controller = self.get(Controller, {});
			return { act: (action, ctx) => controller.act({ session, action }, ctx) };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({ session: principal.session }) : deny("Demo workers only")),
			untraced: true,
		},
	);
});
