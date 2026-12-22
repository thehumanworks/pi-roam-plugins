// A schedule as the form edits it: every field a pick may need, kept while the person tries another pick, and turned
// into the schedule asked for only when it is saved.

import { epochNow, epochPlus } from "@earendil-works/pi-roam/v1";
import { expressionOf, type Repeat, repeatOf } from "./repeat.ts";
import { localZone, type ScheduleInput, wallClock } from "./schedule.ts";

/** What the list "Runs" offers. */
export const PICKS = ["once", "hourly", "daily", "weekdays", "weekly", "custom", "manual"] as const;

/** One of `PICKS`. */
export type Pick = (typeof PICKS)[number];

/** The form's schedule: `at` a date and time ("2026-12-23T15:00"), `until` a date or `""`. */
export type ScheduleDraft = {
	readonly pick: Pick;
	readonly at: string;
	readonly minute: string;
	readonly time: string;
	readonly days: readonly number[];
	readonly expression: string;
	readonly until: string;
	readonly timeZone: string;
};

/** The draft a new task starts from: weekdays at nine, by this browser's clock. */
export function newDraft(): ScheduleDraft {
	const timeZone = localZone();
	return {
		pick: "weekdays",
		at: wallClock(epochPlus(epochNow(), 60 * 60_000), timeZone),
		minute: "0",
		time: "09:00",
		days: [1],
		expression: "0 9 * * 1-5",
		until: "",
		timeZone,
	};
}

/** `schedule` as the form shows it, the fields it doesn't use as in a new draft. */
export function draftOf(schedule: ScheduleInput): ScheduleDraft {
	const fresh = newDraft();
	switch (schedule.kind) {
		case "manual":
			return { ...fresh, pick: "manual" };
		case "in": {
			const at = wallClock(epochPlus(epochNow(), schedule.minutes * 60_000), fresh.timeZone);
			return { ...fresh, pick: "once", at };
		}
		case "once":
			return { ...fresh, pick: "once", at: schedule.at, timeZone: schedule.timeZone ?? fresh.timeZone };
		case "cron": {
			const { kind, ...fields } = repeatOf(schedule.expression);
			return {
				...fresh,
				...fields,
				minute: "minute" in fields ? String(fields.minute) : fresh.minute,
				pick: kind,
				expression: schedule.expression,
				until: schedule.until ?? "",
				timeZone: schedule.timeZone ?? fresh.timeZone,
			};
		}
	}
}

/** The schedule `draft` asks for. */
export function askedOf(draft: ScheduleDraft): ScheduleInput {
	const { pick, at, until, timeZone } = draft;
	if (pick === "manual") return { kind: "manual" };
	if (pick === "once") return { kind: "once", at, timeZone };
	return {
		kind: "cron",
		expression: expressionOf(repeatIn(pick, draft)),
		timeZone,
		...(until === "" ? {} : { until }),
	};
}

function repeatIn(pick: Exclude<Pick, "manual" | "once">, { minute, time, days, expression }: ScheduleDraft): Repeat {
	switch (pick) {
		case "hourly":
			return { kind: pick, minute: Number(minute) };
		case "daily":
		case "weekdays":
			return { kind: pick, time };
		case "weekly":
			return { kind: pick, time, days };
		case "custom":
			return { kind: pick, expression };
	}
}
