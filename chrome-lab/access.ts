import { obj, PersonId, SignInId, type Static } from "@earendil-works/pi-roam/v1";
import { Scope } from "./own.ts";

export const Seat = obj({ person: PersonId, signIn: SignInId, scope: Scope });
export type Seat = Static<typeof Seat>;
export type Ticket = { viewer: string; seat: Seat; deadline: number };

export function admits(
	ticket: Ticket,
	viewer: string,
	principal?: { kind: string; person?: unknown; signIn?: unknown },
) {
	return (
		ticket.viewer === viewer &&
		Date.now() < ticket.deadline &&
		principal?.kind === "person" &&
		principal.person === ticket.seat.person &&
		principal.signIn === ticket.seat.signIn
	);
}

export function controls(active: Pick<Ticket, "viewer" | "seat">, viewer: string, seat: Seat) {
	return (
		active.viewer === viewer &&
		seat.person === active.seat.person &&
		seat.signIn === active.seat.signIn &&
		seat.scope === active.seat.scope
	);
}
