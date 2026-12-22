// A run in its session's transcript: its prompt, with the task as a chip that opens it, and the line after its answer that
// says what follows.

import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { CalendarMonthIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, MessageMention } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import { type RunEntryData, type RunNote, TaskKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./scheduled.module.css";
import { noteWords } from "./words.ts";

const TASK_MENTION = thingMentionType(TaskKind).name;

/** The body of a run's message; whose it is, the transcript says. */
export function RunEntryBody({ entry, session }: EntryRendererProps<RunEntryData>) {
	const { task, name, prompt } = entry.data;
	const subject = useMemo(() => ({ workspace: session, thing: task }), [session, task]);
	return (
		<div data-scheduled-entry={task}>
			<MessageMention label={name} subject={subject} type={TASK_MENTION} />
			<div className={styles.said}>{prompt}</div>
		</div>
	);
}

/** The line after a run's answer: which run it was, where there is a limit, and when the next one is. */
export function RunNoteLine({ entry }: EntryRendererProps<RunNote>) {
	const words = useMessages(messages);
	return (
		<div className={styles.note} data-scheduled-note={entry.data.standing}>
			<CalendarMonthIcon />
			{noteWords(entry.data, words)}
		</div>
	);
}
