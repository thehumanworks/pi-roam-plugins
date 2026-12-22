// The form's schedule: what a task is made with comes back as the same schedule when it is edited.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askedOf, draftOf, newDraft } from "../draft.ts";
import { localZone, type ScheduleInput } from "../schedule.ts";

describe("draftOf", () => {
	it("gives every schedule back as it was", () => {
		const timeZone = "Asia/Tokyo";
		const schedules: readonly ScheduleInput[] = [
			{ kind: "manual" },
			{ kind: "once", at: "2026-12-23T15:00", timeZone },
			{ kind: "cron", expression: "7 * * * *", timeZone },
			{ kind: "cron", expression: "30 8 * * *", timeZone, until: "2027-01-22" },
			{ kind: "cron", expression: "0 9 * * 1-5", timeZone },
			{ kind: "cron", expression: "15 17 * * 0,6", timeZone },
			{ kind: "cron", expression: "*/10 8-18 1 * *", timeZone },
		];
		for (const schedule of schedules) assert.deepEqual(askedOf(draftOf(schedule)), schedule);
	});
});

describe("newDraft", () => {
	it("is weekdays at nine, by this clock", () => {
		assert.deepEqual(askedOf(newDraft()), { kind: "cron", expression: "0 9 * * 1-5", timeZone: localZone() });
	});
});
