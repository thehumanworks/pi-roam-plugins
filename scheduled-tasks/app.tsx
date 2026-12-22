// The Scheduled app: every task the reader is let in on, the soonest next run first, and the task opened from it.

import { Button } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type SelectionRow } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	AddThing,
	type AppProps,
	CalendarMonthIcon,
	ChoiceRow,
	ErrorLine,
	HostedView,
	NotAvailable,
	RowList,
	RowNote,
	useAction,
	useLinks,
	useMessages,
	useSelection,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitledPage } from "@earendil-works/pi-roam/v1/web/things";
import { EveryTask, TaskKind, type TaskSummary } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./scheduled.module.css";
import { scheduleWords, standingWords, type Words } from "./words.ts";

/** The app (see the file's head). */
export function ScheduledAppView({ focus, route }: AppProps) {
	if (focus === null) return <Tasks />;
	return (
		<HostedView
			onPiece={(piece, how) => (how === "push" ? route.go(undefined, piece) : route.replace(undefined, piece))}
			piece={route.inner}
			target={focus}
		/>
	);
}

const MAKES = ["info", "makes"] as const;

/** Every task, and a new one in Global for those who may make it there. */
function Tasks() {
	const words = useMessages(messages);
	const { t } = words;
	const tasks = useSelection(EveryTask, { workspace: PI_WORKSPACE });
	const pi = useWorkspace(PI_WORKSPACE, MAKES);
	const global = pi.kind === "ready" ? pi.held.data : undefined;
	const sheet = useSheet();
	const links = useLinks();
	const more = useAction();
	return (
		<div className={styles.page} data-scheduled-app="">
			<TitledPage Icon={CalendarMonthIcon} subtitle={t("appSubtitle")} title={t("app")}>
				{global?.makes.includes(TaskKind.name) === true ? (
					<div className={styles.actions}>
						<Button hierarchy="primary" iconStart={<AddIcon />} onClick={() => sheet.open("new")}>
							{t("newTask")}
						</Button>
					</div>
				) : null}
				{tasks.kind === "unavailable" ? <NotAvailable /> : null}
				{tasks.kind === "failed" ? <ErrorLine text={tasks.error} /> : null}
				{tasks.kind === "ready" ? (
					<>
						{tasks.rows.length === 0 ? <RowNote>{t("empty")}</RowNote> : null}
						<RowList>
							{tasks.rows.map((row) => (
								<TaskRow
									href={links.href({ kind: "thing", workspace: row.parent, thing: row.row })}
									key={row.row}
									row={row}
									words={words}
								/>
							))}
						</RowList>
						{tasks.moreAfter ? (
							<Button
								hierarchy="tertiary"
								onClick={() => void more.run((ctx) => tasks.more(ctx))}
								pending={more.pending}
							>
								{t("more")}
							</Button>
						) : null}
						<ErrorLine text={more.error} />
					</>
				) : null}
			</TitledPage>
			{global !== undefined && sheet.isOpen("new") ? (
				<AddThing
					onAdded={sheet.close}
					onClose={sheet.close}
					start={{ kind: TaskKind.name }}
					workspace={global.info.workspace}
				/>
			) : null}
		</div>
	);
}

/** One task: its name, when it runs, and its next run or why there is none. */
function TaskRow({ row, href, words }: { readonly row: SelectionRow; readonly href: string; readonly words: Words }) {
	// The kind's own summary, published by its server; none for an instant after a make.
	const summary = row.summary as TaskSummary | null;
	return (
		<ChoiceRow
			data={{ "data-scheduled-row": row.row }}
			description={
				summary === null
					? undefined
					: summary.standing === "manual"
						? scheduleWords(summary.schedule, words)
						: `${scheduleWords(summary.schedule, words)} · ${standingWords(summary.standing, summary.nextAt, words)}`
			}
			href={href}
			Icon={CalendarMonthIcon}
			name={row.name}
		/>
	);
}
