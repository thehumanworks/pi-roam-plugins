// An agent step's own session, live. Pi Durable commits and streams the conversation in the session's worker, and Pi's
// transcript follows it there: thinking, tool calls and messages. Nothing is copied into the workflow or its history,
// and Pi checks the reader's access to the session itself.
import type { ThingId } from "@earendil-works/pi-roam/v1";
import { ArrowBackIcon, type SidePartToken, useRegistry } from "@earendil-works/pi-roam/v1/web";
import {
	SessionParts,
	type SessionSide,
	SessionSideProvider,
	Transcript,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AgentSession } from "./contract.ts";
import s from "./workflows.module.css";

/** Which steps of the shown run have a session to open, for the views that draw steps. */
export type Live = {
	sessions: ReadonlySet<string>;
	watching: string | undefined;
	onWatch: (step: string) => void;
};

/** The control beside a step's plain status that opens or closes its session. */
export function SessionToggle({
	step,
	label,
	running,
	open,
	onToggle,
	className,
}: {
	step: string;
	label: string;
	running: boolean;
	open: boolean;
	onToggle: () => void;
	className?: string;
}) {
	const words = open ? "Hide session" : running ? "Watch live" : "View session";
	return (
		<button
			type="button"
			className={`${s.watch} ${className ?? ""}`}
			aria-expanded={open}
			aria-label={`${words}: ${label}`}
			data-session-toggle={step}
			onClick={(event) => {
				// On the canvas, a press on the card itself selects the step.
				event.stopPropagation();
				onToggle();
			}}
		>
			{running && <WorkingMark working />}
			{words}
		</button>
	);
}

/** When a view swap removes or disables the focused control, focus goes on to `target`, never to the page's start.
 * Focus that is somewhere else on purpose, as on the card whose toggle was pressed, stays. */
export function useFocusAfter(
	view: string | undefined,
	container: RefObject<HTMLElement | null>,
	target: () => Element | null | undefined,
) {
	const last = useRef(view);
	const find = useRef(target);
	useEffect(() => {
		find.current = target;
	});
	useEffect(() => {
		if (last.current === view) return;
		last.current = view;
		const active = document.activeElement;
		// A control that has just become inert can still count as focused until the next frame.
		const kept = active && !active.closest("[inert]") && !active.contains(container.current);
		if (kept) return;
		const next = find.current();
		if (next instanceof HTMLElement) next.focus();
	}, [view, container]);
}

type Detail = { part: string; piece: readonly string[] };

/** The conversation, read only. A press on a line of the agent's work opens its details over the transcript. */
export function SessionStream({ session, conversation }: AgentSession) {
	const area = useId();
	const parts = useRegistry(SessionParts);
	const [detail, setDetail] = useState<Detail | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const back = useRef<HTMLButtonElement>(null);
	const line = useRef<Element | null>(null);
	const side = useMemo<SessionSide>(
		() => ({
			area,
			// Entries of the session's area (a run's steps, a file) open here. There is no place for other things.
			open: (target: SidePartToken<unknown> | ThingId, value?: unknown) => {
				if (typeof target === "string") return;
				const entry = parts?.find((part) => part.slot === "side" && part.part === target.part);
				if (entry?.slot !== "side") return;
				line.current = document.activeElement;
				setDetail({ part: entry.part, piece: entry.pieceOf(value) });
			},
		}),
		[area, parts],
	);
	const entry = detail && parts?.find((part) => part.slot === "side" && part.part === detail.part);
	const Part = entry?.slot === "side" ? entry.component : null;
	useFocusAfter(Part ? "detail" : "transcript", root, () => (Part ? back.current : line.current));
	return (
		<SessionSideProvider value={side}>
			<div className={s.stream} data-session-stream={conversation} ref={root}>
				<div className={s.transcript} inert={!!Part}>
					<Transcript session={session} conversation={conversation} />
				</div>
				{detail && Part && (
					<div className={s.streamDetail} data-session-detail="">
						<button
							type="button"
							className={s.quiet}
							onClick={() => setDetail(null)}
							data-session-back=""
							ref={back}
						>
							<ArrowBackIcon /> Back to session
						</button>
						<div className={s.streamPart}>
							<Part
								session={session}
								conversation={conversation}
								piece={detail.piece}
								onPiece={(piece) => setDetail({ part: detail.part, piece })}
							/>
						</div>
					</div>
				)}
			</div>
		</SessionSideProvider>
	);
}
