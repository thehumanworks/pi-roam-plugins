// When a task runs. A schedule is stored as people say it, a wall-clock time or a cron expression in a named time zone,
// never as an instant: 09:00 stays 09:00 when the clocks change. `croner` reads both. Pure: the server decides with it
// and the page previews with it.

import {
	type EpochMs,
	epochOf,
	int,
	lit,
	NO_TIME,
	obj,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { Cron } from "croner";

/** An IANA time zone ("Europe/London"). */
const TimeZone = str({ min: 1, max: 64 });

/** Never by itself: only Run now. */
const Manual = obj({ kind: lit("manual") });

/** Once, at a wall-clock time `at` ("2026-12-23T15:00"). */
const Once = { kind: lit("once"), at: str({ max: 40 }) };

/** Again and again, by a five-field cron expression, through the day `until` ("2027-01-22") when there is one. */
const Repeating = {
	kind: lit("cron"),
	expression: str({ max: 200 }),
	until: opt(str({ max: 40 })),
};

/** When a task runs, as stored. */
export const Schedule = union([
	Manual,
	obj({ ...Once, timeZone: TimeZone }),
	obj({ ...Repeating, timeZone: TimeZone }),
]);

/** When a task runs, as stored (see the schema). */
export type Schedule = Static<typeof Schedule>;

/**
 * When a task runs, as asked: a time zone left out is this Pi's computer's, and `in` is once, some minutes from now.
 */
export const ScheduleInput = union([
	Manual,
	obj({ ...Once, timeZone: opt(TimeZone) }),
	obj({ ...Repeating, timeZone: opt(TimeZone) }),
	obj({ kind: lit("in"), minutes: int({ min: 1, max: 525_600 }) }),
]);

/** When a task runs, as asked (see the schema). */
export type ScheduleInput = Static<typeof ScheduleInput>;

const MINUTE_MS = 60_000;

/** What is wrong with a schedule asked for. */
export type ScheduleFault = "expression" | "time" | "past" | "until" | "zone";

/** A schedule as it would be stored, or what is wrong with it. */
export type Placed =
	| { readonly kind: "ok"; readonly schedule: Schedule }
	| { readonly kind: "fault"; readonly fault: ScheduleFault };

/** The options every schedule is read with: five fields, a job that never starts a timer of its own. */
const OPTIONS = { mode: "5-part", paused: true } as const;

/** `schedule` as `croner` reads it; none for one that never runs by itself. */
function cronOf(schedule: Schedule): Cron | undefined {
	switch (schedule.kind) {
		case "manual":
			return undefined;
		case "once":
			return new Cron(`${schedule.at}:00`, { ...OPTIONS, timezone: schedule.timeZone });
		case "cron":
			return new Cron(schedule.expression, {
				...OPTIONS,
				timezone: schedule.timeZone,
				// croner stops before `stopAt`: the day's last minute still runs.
				...(schedule.until === undefined ? {} : { stopAt: `${schedule.until}T23:59:59` }),
			});
	}
}

/** The first time `schedule` is due after `after`; `NO_TIME`: never again. */
export function nextAfter(schedule: Schedule, after: EpochMs): EpochMs {
	const next = cronOf(schedule)?.nextRun(new Date(after));
	return next ? epochOf(next.getTime()) : NO_TIME;
}

/** The last time `schedule` was due up to and at `now`; `NO_TIME`: not yet. */
export function lastDue(schedule: Schedule, now: EpochMs): EpochMs {
	// Runs are on the minute and croner's answer lies before its reference: the second after `now` lets `now` in.
	const [last] = cronOf(schedule)?.previousRuns(1, new Date(now + 1_000)) ?? [];
	return last === undefined ? NO_TIME : epochOf(last.getTime());
}

/** `asked` as it is stored, its time zone `here` where it names none; or what is wrong with it. */
export function placed(asked: ScheduleInput, now: EpochMs, here: string): Placed {
	if (asked.kind === "manual") return { kind: "ok", schedule: asked };
	if (asked.kind === "in") {
		// Up to the next whole minute: never earlier than asked.
		const at = Math.ceil((now + asked.minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
		return { kind: "ok", schedule: { kind: "once", at: wallClock(epochOf(at), here), timeZone: here } };
	}
	const schedule: Schedule = { ...asked, timeZone: asked.timeZone ?? here };
	if (!isZone(schedule.timeZone)) return fault("zone");
	if (schedule.kind === "once" && !isWallClock(schedule.at)) return fault("time");
	if (schedule.kind === "cron") {
		if (schedule.until !== undefined && !isWallClock(`${schedule.until}T00:00`)) return fault("until");
		// Checked here for its message's sake, and its field count: croner reads a string with a colon as a date.
		const fields = schedule.expression.trim().split(/\s+/).length;
		if (fields !== 5 || !Cron.validate(schedule.expression, OPTIONS).valid) return fault("expression");
	}
	return nextAfter(schedule, now) === NO_TIME ? fault("past") : { kind: "ok", schedule };
}

function fault(what: ScheduleFault): Placed {
	return { kind: "fault", fault: what };
}

/** Whether `zone` is a time zone this computer knows. */
function isZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** Whether `text` is a real "2026-12-23T15:00". */
function isWallClock(text: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return false;
	const date = new Date(`${text}Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/** What a clock in `timeZone` shows at `at`, as a schedule writes it ("2026-12-23T15:00"). */
export function wallClock(at: EpochMs, timeZone: string): string {
	// Swedish writes dates as ISO 8601 does, with a space.
	const swedish = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
	return swedish.format(at).replace(" ", "T");
}

/** The time zone of the computer (or browser) this runs on. */
export function localZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
