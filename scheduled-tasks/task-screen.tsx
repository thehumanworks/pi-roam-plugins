// A task's view: where it stands, its switch and Run now, its fields, and its runs, each a link to its session.

import { Button } from "@earendil-works/elanor-react";
import { ThingPlace } from "@earendil-works/pi-roam/v1";
import {
	CalendarMonthIcon,
	CheckIcon,
	ChoiceRow,
	ErrorIcon,
	ErrorLine,
	HistoryIcon,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingViewProps,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useMessageText,
} from "@earendil-works/pi-roam/v1/web";
import { TitledPage } from "@earendil-works/pi-roam/v1/web/things";
import { type ComponentType, useState } from "react";
import { type Outcome, type Run, standingOf, type TaskKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./scheduled.module.css";
import { TaskEditor } from "./task-form.tsx";
import { dateWords, outcomeWords, taskWords, type Words } from "./words.ts";

/** What the view reads. */
export const TASK_READ = ["name", "task", "runs"] as const;

const WORKSPACE = ["workspace"] as const;

/** How many runs show at first, above the task's fields, and how many each Show more adds. */
const FIRST_RUNS = 3;
const MORE_RUNS = 20;

/** A task's view (see the file's head). */
export function TaskScreen({ thing, workspace, held }: ThingViewProps<typeof TaskKind, typeof TASK_READ>) {
	const words = useMessages(messages);
	const { t } = words;
	const { name, task, runs } = held.data;
	const { read, edit, run } = held.can;
	const turning = useAction(edit);
	const running = useAction(run);
	const more = useAction(read);
	// Where it lives, which may be above where it is seen from: that decides what a run is.
	const place = useHeld(ThingPlace, { thing }, WORKSPACE);
	const home = place.kind === "ready" ? place.held.data.workspace : workspace;
	const standing = standingOf(task);
	const [shown, setShown] = useState(FIRST_RUNS);
	const showMore = () => {
		setShown(shown + MORE_RUNS);
		if (runs.rows.length < shown + MORE_RUNS && runs.moreAfter && read !== undefined)
			void more.run((ctx) => read.moreRuns(ctx));
	};
	return (
		<div className={styles.page} data-scheduled-task={standing}>
			<TitledPage Icon={CalendarMonthIcon} subtitle={taskWords(task, standing, words)} title={name}>
				{standing === "manual" ? null : (
					<RowList>
						<SwitchRow
							checked={task.enabled}
							disabled={turning.pending}
							label={t("active")}
							onChange={
								edit === undefined
									? undefined
									: (enabled) => void turning.run((ctx) => edit.change({ enabled }, ctx))
							}
						/>
					</RowList>
				)}
				<ErrorLine text={turning.error} />
				{run === undefined ? null : (
					<div className={styles.actions}>
						<Button
							data-scheduled-run=""
							hierarchy="secondary"
							onClick={() => void running.run((ctx) => run.runNow({}, ctx))}
							pending={running.pending}
						>
							{t("runNow")}
						</Button>
					</div>
				)}
				<ErrorLine text={running.error} />
				<RowHeading>{t("history")}</RowHeading>
				{runs.rows.length === 0 ? <RowNote>{t("noRuns")}</RowNote> : null}
				<RowList data={{ "data-scheduled-runs": "" }}>
					{runs.rows.slice(0, shown).map((one) => (
						<RunRow key={one.run} run={one} words={words} />
					))}
				</RowList>
				{(runs.rows.length > shown || runs.moreAfter) && read !== undefined ? (
					<div className={styles.actions}>
						<Button hierarchy="tertiary" onClick={showMore} pending={more.pending}>
							{t("more")}
						</Button>
					</div>
				) : null}
				<TaskEditor change={edit?.change} held={edit} task={task} workspace={home} />
			</TitledPage>
		</div>
	);
}

/** One run: when it was due, what came of it, a link to its session where it started one. */
function RunRow({ run, words }: { readonly run: Run; readonly words: Words }) {
	const links = useLinks();
	const { outcome, trigger } = run;
	const said = outcomeWords(outcome, words);
	const how = trigger === "manual" ? words.t("byHand", said) : trigger === "catch-up" ? words.t("late", said) : said;
	const problem = outcome.kind === "failed" ? <Failed problem={outcome.problem} /> : undefined;
	const row = {
		data: { "data-scheduled-outcome": outcome.kind },
		description: problem ?? how,
		Icon: ICONS[outcome.kind],
		name: dateWords(run.dueAt, words.locale),
	};
	return outcome.kind === "started" ? (
		<ChoiceRow {...row} href={links.href({ kind: "workspace", workspace: outcome.session })} />
	) : (
		<ChoiceRow {...row} />
	);
}

const ICONS: Readonly<Record<Outcome["kind"], ComponentType>> = {
	starting: HistoryIcon,
	started: CheckIcon,
	skipped: HistoryIcon,
	failed: ErrorIcon,
};

/** Why a run could not start, in its own plugin's words, and the words of what failed. */
function Failed({ problem }: { readonly problem: Extract<Outcome, { kind: "failed" }>["problem"] }) {
	const text = useMessageText();
	return (
		<span className={styles.said}>
			{text(problem.message)}
			{problem.details === "" ? null : `\n${problem.details}`}
		</span>
	);
}
