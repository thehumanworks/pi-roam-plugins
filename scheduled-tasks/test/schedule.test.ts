// When a task runs: next and last times across time zones and clock changes, and what a schedule asked for is refused for.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, epochOf, NO_TIME } from "@earendil-works/pi-roam/v1";
import { expressionOf, type Repeat, repeatOf } from "../repeat.ts";
import { lastDue, nextAfter, placed, type Schedule, type ScheduleInput, wallClock } from "../schedule.ts";

const LONDON = "Europe/London";

function at(iso: string): EpochMs {
	return epochOf(Date.parse(iso));
}

function cron(expression: string, until?: string): Schedule {
	return { kind: "cron", expression, timeZone: LONDON, ...(until === undefined ? {} : { until }) };
}

describe("nextAfter", () => {
	it("keeps the wall-clock time when the clocks change", () => {
		const nine = cron("0 9 * * *");
		assert.equal(nextAfter(nine, at("2026-03-28T10:00Z")), at("2026-03-29T08:00Z"));
		assert.equal(nextAfter(nine, at("2026-03-27T10:00Z")), at("2026-03-28T09:00Z"));
	});

	it("runs a time the clocks skip once they have, and one they repeat once", () => {
		assert.equal(nextAfter(cron("30 1 * * *"), at("2026-03-28T12:00Z")), at("2026-03-29T01:00Z"));
		const repeated = nextAfter(cron("30 1 * * *"), at("2026-10-24T12:00Z"));
		assert.equal(nextAfter(cron("30 1 * * *"), repeated), at("2026-10-26T01:30Z"));
	});

	it("lets the last day run whole, then never again", () => {
		const late = cron("59 23 * * *", "2026-12-24");
		assert.equal(nextAfter(late, at("2026-12-24T12:00Z")), at("2026-12-24T23:59Z"));
		assert.equal(nextAfter(late, at("2026-12-24T23:59Z")), NO_TIME);
	});

	it("is once for a one-time task, and never for a manual one", () => {
		const once: Schedule = { kind: "once", at: "2026-07-01T15:00", timeZone: LONDON };
		assert.equal(nextAfter(once, at("2026-06-01T00:00Z")), at("2026-07-01T14:00Z"));
		assert.equal(nextAfter(once, at("2026-07-01T14:00Z")), NO_TIME);
		assert.equal(nextAfter({ kind: "manual" }, at("2026-07-01T14:00Z")), NO_TIME);
	});
});

describe("lastDue", () => {
	it("is the newest time up to and at now", () => {
		const nine = cron("0 9 * * *");
		assert.equal(lastDue(nine, at("2026-12-22T09:00:00Z")), at("2026-12-22T09:00Z"));
		assert.equal(lastDue(nine, at("2026-12-22T08:59:59Z")), at("2026-12-21T09:00Z"));
		const once: Schedule = { kind: "once", at: "2026-07-01T15:00", timeZone: LONDON };
		assert.equal(lastDue(once, at("2026-07-05T00:00Z")), at("2026-07-01T14:00Z"));
	});
});

describe("placed", () => {
	const now = at("2026-12-22T01:30:20Z");
	const faultOf = (asked: ScheduleInput) => {
		const answer = placed(asked, now, LONDON);
		return answer.kind === "fault" ? answer.fault : answer.kind;
	};

	it("takes this computer's time zone where none is named", () => {
		assert.deepEqual(placed({ kind: "cron", expression: "0 9 * * *" }, now, LONDON), {
			kind: "ok",
			schedule: { kind: "cron", expression: "0 9 * * *", timeZone: LONDON },
		});
	});

	it("reads minutes from now as the first whole minute not earlier", () => {
		assert.deepEqual(placed({ kind: "in", minutes: 20 }, now, LONDON), {
			kind: "ok",
			schedule: { kind: "once", at: "2026-12-22T01:51", timeZone: LONDON },
		});
	});

	it("says what is wrong", () => {
		assert.equal(faultOf({ kind: "cron", expression: "0 9 * *" }), "expression");
		assert.equal(faultOf({ kind: "cron", expression: "*/5 * * * * *" }), "expression");
		assert.equal(faultOf({ kind: "cron", expression: "61 9 * * *" }), "expression");
		assert.equal(faultOf({ kind: "cron", expression: "0 9 * * *", timeZone: "Mars/Olympus" }), "zone");
		assert.equal(faultOf({ kind: "cron", expression: "0 9 * * *", until: "2026-02-31" }), "until");
		assert.equal(faultOf({ kind: "cron", expression: "0 9 * * *", until: "2026-12-01" }), "past");
		assert.equal(faultOf({ kind: "once", at: "2026-12-32T09:00" }), "time");
		assert.equal(faultOf({ kind: "once", at: "2026-12-21T09:00" }), "past");
	});
});

describe("wallClock", () => {
	it("is what a schedule writes", () => {
		assert.equal(wallClock(at("2026-07-01T14:00Z"), LONDON), "2026-07-01T15:00");
	});
});

describe("repeats", () => {
	it("are found again from their expressions", () => {
		const repeats: readonly Repeat[] = [
			{ kind: "hourly", minute: 5 },
			{ kind: "daily", time: "09:05" },
			{ kind: "weekdays", time: "18:30" },
			{ kind: "weekly", time: "00:00", days: [0, 3] },
			{ kind: "custom", expression: "*/15 9-17 * * 1-5" },
		];
		for (const repeat of repeats) assert.deepEqual(repeatOf(expressionOf(repeat)), repeat);
	});
});
