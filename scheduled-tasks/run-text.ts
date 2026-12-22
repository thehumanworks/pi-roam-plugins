// What a run says to its agent: the task's prompt after a few lines on what woke it, so an agent nobody is watching
// knows that, how late it is, and how to end.

import { wallClock } from "./schedule.ts";
import type { Claim } from "./store.ts";

/** The text of a claimed run of a task named `name`: come back to its own chat (`chat`), or alone in a new session. */
export function runText({ task, run, number }: Claim, name: string, where: "chat" | "session", zone: string): string {
	const due = `${wallClock(run.dueAt, zone).replace("T", " ")} ${zone}`;
	const lines = [
		run.trigger === "manual"
			? `This is the scheduled task "${name}", started by hand.`
			: `This is the scheduled task "${name}", due ${due}. It started by itself: nobody may be watching.`,
	];
	if (run.trigger === "catch-up")
		lines.push("It is late: Pi wasn't running at that time. Check that the work still makes sense now.");
	if (task.schedule.kind === "cron") {
		if (number > 0 && task.maxRuns > 0)
			lines.push(`This is run ${number} of ${task.maxRuns}. The task stops by itself after the last one.`);
		if (where === "chat")
			lines.push(`It comes back on its schedule. Once it has nothing left to do, remove it (task ${task.task}).`);
		lines.push("Pi shows the count and the next run under your answer: don't write them yourself.");
	}
	if (where === "session" && task.tidy)
		lines.push(
			"You are asked to archive this session with pi__sessions__session__archive if there is nothing a person " +
				"needs to know, decide or do. Otherwise leave it open.",
		);
	return `<scheduled-task>\n${lines.join("\n")}\n</scheduled-task>\n\n${task.prompt}`;
}
