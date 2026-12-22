// Schedules and runs in words, in the reader's language and by their own clock.

import type { EpochMs, MessagesOf, Translator } from "@earendil-works/pi-roam/v1";
import type { Outcome, RunNote, Standing, Task } from "./contract.ts";
import type { messages } from "./messages.ts";
import { repeatOf } from "./repeat.ts";
import type { Schedule } from "./schedule.ts";

/** The plugin's messages in the reader's language, and the language. */
export type Words = {
	readonly t: Translator<(typeof messages)["namespace"], MessagesOf<typeof messages>>;
	readonly locale: string | undefined;
};

/** When `schedule` runs ("Weekdays at 09:00"). */
export function scheduleWords(schedule: Schedule, { t, locale }: Words): string {
	switch (schedule.kind) {
		case "manual":
			return t("manual");
		case "once":
			return t("onceAt", dateWords(Date.parse(`${schedule.at}Z`) as EpochMs, locale, "UTC"));
		case "cron": {
			const repeat = repeatOf(schedule.expression);
			switch (repeat.kind) {
				case "hourly":
					return t("hourlyAt", repeat.minute);
				case "daily":
					return t("dailyAt", timeWords(repeat.time, locale));
				case "weekdays":
					return t("weekdaysAt", timeWords(repeat.time, locale));
				case "weekly":
					return t(
						"weeklyAt",
						repeat.days.map((day) => dayName(day, locale)).join(", "),
						timeWords(repeat.time, locale),
					);
				case "custom":
					return repeat.expression;
			}
		}
	}
}

/** Where a task stands ("Next run Tue 23 Dec, 09:00"). */
export function standingWords(standing: Standing, nextAt: EpochMs, { t, locale }: Words): string {
	return standing === "active" ? t("nextRun", dateWords(nextAt, locale)) : t(standing);
}

/** Where `task` stands, and how many of its runs are done where it has a limit. */
export function taskWords(task: Task, standing: Standing, words: Words): string {
	const stands = standingWords(standing, task.nextAt, words);
	const limited = task.schedule.kind === "cron" && task.maxRuns > 0;
	return limited ? `${stands} · ${words.t("ranOf", task.ran, task.maxRuns)}` : stands;
}

/** What follows a run ("Run 2 of 3 · Next run Tue 23 Dec, 09:00"). */
export function noteWords({ number, maxRuns, ran, standing, nextAt }: RunNote, words: Words): string {
	const stands = standingWords(standing, nextAt, words);
	if (maxRuns === 0) return stands;
	return `${number > 0 ? words.t("runOf", number, maxRuns) : words.t("ranOf", ran, maxRuns)} · ${stands}`;
}

/** What came of a run. */
export function outcomeWords(outcome: Outcome, { t }: Words): string {
	return outcome.kind === "skipped" ? t(outcome.why) : t(outcome.kind);
}

/** The date and time `at`, by the reader's clock or `timeZone`'s ("Tue 23 Dec, 09:00"). */
export function dateWords(at: EpochMs, locale: string | undefined, timeZone?: string): string {
	return new Intl.DateTimeFormat(locale, {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "numeric",
		minute: "2-digit",
		timeZone,
	}).format(at);
}

/** The time of day `time` ("09:00") as the reader writes it ("9:00 AM"). */
function timeWords(time: string, locale: string | undefined): string {
	const format = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
	return format.format(Date.parse(`1970-01-01T${time}Z`));
}

/** Day of the week `day` (Sunday 0) by its short name. */
export function dayName(day: number, locale: string | undefined): string {
	// 4 January 1970 was a Sunday.
	return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format((3 + day) * 86_400_000);
}
