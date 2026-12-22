// A task's fields, for a new one (`TaskMake`) and an existing one (`TaskEditor`, which saves only what was changed). A
// task living in a session has no folder or model of its own: its runs are that chat's.

import { Button, Field, Input, TextArea } from "@earendil-works/elanor-react";
import { epochNow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type LocationChoiceInputOrNull,
	type ModelChoiceOrNull,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	ErrorLine,
	type MakeProps,
	PickRow,
	RowList,
	RowNote,
	useAction,
	useMakeState,
	useMessages,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { LocationPicker, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useMemo, useState } from "react";
import type { Task, TaskChange, TaskInput } from "./contract.ts";
import { askedOf, draftOf, newDraft, PICKS, type ScheduleDraft } from "./draft.ts";
import { messages } from "./messages.ts";
import { localZone, nextAfter, placed } from "./schedule.ts";
import styles from "./scheduled.module.css";
import { dateWords, dayName } from "./words.ts";

const INFO = ["info"] as const;

/** The fields as the form edits them. */
type Draft = {
	readonly prompt: string;
	readonly schedule: ScheduleDraft;
	readonly model: ModelChoiceOrNull;
	readonly location: LocationChoiceInputOrNull;
	readonly worktree: boolean;
	readonly tidy: boolean;
	/** As typed; `""`: no limit. */
	readonly maxRuns: string;
};

/** What `draft` asks for, or the line saying what is missing. */
function useAsked(draft: Draft): { readonly input: TaskInput } | { readonly line: string } {
	const { t } = useMessages(messages);
	const { schedule: asked, maxRuns, ...rest } = draft;
	if (rest.prompt.trim() === "") return { line: t("promptMissing") };
	const schedule = askedOf(asked);
	const answer = placed(schedule, epochNow(), localZone());
	return answer.kind === "fault"
		? { line: t(answer.fault) }
		: { input: { ...rest, schedule, maxRuns: Number(maxRuns) } };
}

/** The make form. */
export function TaskMake({ workspace, prefill, blocked, onState }: MakeProps<TaskInput>) {
	const [draft, setDraft] = useState<Draft>(() => ({
		prompt: prefill?.prompt ?? "",
		schedule: prefill?.schedule === undefined ? newDraft() : draftOf(prefill.schedule),
		model: prefill?.model ?? null,
		location: prefill?.location ?? null,
		worktree: prefill?.worktree ?? false,
		tidy: prefill?.tidy ?? false,
		maxRuns: limitText(prefill?.maxRuns),
	}));
	const fallback = useFallbackModel(workspace);
	const asked = useAsked({ ...draft, model: draft.model ?? fallback });
	const line = "line" in asked ? asked.line : undefined;
	const name = nameFor(draft.prompt);
	// `asked` is made anew each render: the draft it comes from says when it changed.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above.
	useMakeState(
		onState,
		() =>
			"line" in asked ? { kind: "missing", line: asked.line, name } : { kind: "ready", input: asked.input, name },
		[draft, line, fallback],
	);
	return (
		<div inert={blocked}>
			<TaskFields draft={draft} fallback={fallback} onChange={setDraft} preview workspace={workspace} />
		</div>
	);
}

/** Limit `maxRuns` as the form shows it. */
function limitText(maxRuns = 0): string {
	return maxRuns === 0 ? "" : String(maxRuns);
}

/** The longest name taken from a prompt, in characters. */
const NAME_MAX = 50;

/** A name for a task doing `prompt`: its first line, whole words of it; `""` while it is empty. */
function nameFor(prompt: string): string {
	const line = prompt.trim().split("\n", 1)[0] ?? "";
	if (line.length <= NAME_MAX) return line.replace(/[.:]$/, "");
	const cut = line.slice(0, NAME_MAX);
	return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), NAME_MAX / 2))}…`;
}

/**
 * The model a new task in `workspace` names where the session defaults there name none, as a new session's start screen
 * does; none in a session, whose runs are its own agent's.
 */
function useFallbackModel(workspace: WorkspaceId): ModelChoiceOrNull {
	const chat = useIsSession(workspace) !== false;
	const nearest = useNearestDefaults(workspace);
	const models = useSessionModels(workspace, "new");
	const none = !chat && nearest.kind === "ready" && (nearest.defaults?.model ?? null) === null;
	const rows = none && models.kind === "ready" ? models.rows : undefined;
	// One choice while the models stay: the form's state is keyed on it.
	return useMemo(() => (rows === undefined ? null : (firstOffered(rows) ?? null)), [rows]);
}

/** Whether `workspace` is a session; `undefined` until that is known. */
function useIsSession(workspace: WorkspaceId): boolean | undefined {
	const place = useWorkspace(workspace, INFO);
	return place.kind === "ready" ? place.held.data.info.kind === SessionWorkspace.name : undefined;
}

/**
 * An existing task's fields, shown to a reader and, with `change`, edited: Save sends the fields that differ from the
 * task as it was when the editing began, so another person's change of the others stays.
 */
export function TaskEditor({
	task,
	workspace,
	change,
	held,
}: {
	readonly task: Task;
	readonly workspace: WorkspaceId;
	readonly change:
		| ((
				change: TaskChange,
				ctx: Parameters<Parameters<ReturnType<typeof useAction>["run"]>[0]>[0],
		  ) => Promise<unknown>)
		| undefined;
	readonly held: Parameters<typeof useAction>[0];
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [editing, setEditing] = useState<{ readonly from: Draft; readonly draft: Draft }>();
	const saved: Draft = { ...task, schedule: draftOf(task.schedule), maxRuns: limitText(task.maxRuns) };
	const draft = editing?.draft ?? saved;
	const asked = useAsked(draft);
	// At its limit there is no next run to promise: the task says so once it is saved.
	const over = draft.maxRuns !== "" && task.ran >= Number(draft.maxRuns);
	const save = async () => {
		if (change === undefined || editing === undefined || "line" in asked) return;
		const { from } = editing;
		const differs = (key: keyof Draft) => JSON.stringify(from[key]) !== JSON.stringify(draft[key]);
		const changed = Object.fromEntries(Object.entries(asked.input).filter(([key]) => differs(key as keyof Draft)));
		const result = await action.run((ctx) => change(changed, ctx));
		if (result.kind === "done") setEditing(undefined);
	};
	return (
		<div data-scheduled-editor={editing === undefined ? "saved" : "edited"}>
			<TaskFields
				draft={draft}
				onChange={
					change === undefined
						? undefined
						: (next) => setEditing((now) => ({ from: now?.from ?? saved, draft: next }))
				}
				preview={editing !== undefined && !over}
				workspace={workspace}
			/>
			{editing === undefined ? null : (
				<div className={styles.actions}>
					<Button
						disabled={"line" in asked}
						hierarchy="primary"
						onClick={() => void save()}
						pending={action.pending}
					>
						{t("save")}
					</Button>
					<Button hierarchy="tertiary" onClick={() => setEditing(undefined)}>
						{t("discard")}
					</Button>
				</div>
			)}
			<ErrorLine text={"line" in asked ? asked.line : action.error} />
		</div>
	);
}

type FieldsProps = {
	readonly draft: Draft;
	/** The model shown while the draft and the place name none. */
	readonly fallback?: ModelChoiceOrNull;
	/** Left out: shown, not edited. */
	readonly onChange: ((draft: Draft) => void) | undefined;
	readonly workspace: WorkspaceId;
};

/** The fields: the prompt, when it runs, and for a task that starts sessions what they start with. */
function TaskFields({
	draft,
	fallback = null,
	onChange,
	preview,
	workspace,
}: FieldsProps & {
	/** Whether to say when the schedule would run next: not where the saved task says it already. */
	readonly preview: boolean;
}) {
	const { t } = useMessages(messages);
	const chat = useIsSession(workspace);
	return (
		<div data-scheduled-fields="">
			<Field.Root className={styles.prompt}>
				<Field.Label>{t("prompt")}</Field.Label>
				<TextArea
					onValueChange={(prompt: string) => onChange?.({ ...draft, prompt })}
					readOnly={onChange === undefined}
					rows={6}
					value={draft.prompt}
				/>
				<Field.Description>{t("promptHint")}</Field.Description>
			</Field.Root>
			<ScheduleRows
				maxRuns={draft.maxRuns}
				onChange={onChange === undefined ? undefined : (schedule) => onChange({ ...draft, schedule })}
				onMaxRuns={onChange === undefined ? undefined : (maxRuns) => onChange({ ...draft, maxRuns })}
				preview={preview}
				schedule={draft.schedule}
			/>
			{chat === undefined ? null : <RowNote>{t(chat ? "chatNote" : "placeNote")}</RowNote>}
			{chat === false ? (
				<SessionRows draft={draft} fallback={fallback} onChange={onChange} workspace={workspace} />
			) : null}
		</div>
	);
}

/** When the task runs: the repeat, the fields it needs, and the time that makes its next run. */
function ScheduleRows({
	schedule,
	onChange,
	maxRuns,
	onMaxRuns,
	preview,
}: {
	readonly maxRuns: string;
	readonly onMaxRuns: ((maxRuns: string) => void) | undefined;
	readonly preview: boolean;
	readonly schedule: ScheduleDraft;
	readonly onChange: ((schedule: ScheduleDraft) => void) | undefined;
}) {
	const { t, locale } = useMessages(messages);
	const { pick } = schedule;
	const set = (fields: Partial<ScheduleDraft>) => onChange?.({ ...schedule, ...fields });
	const readOnly = onChange === undefined;
	const now = epochNow();
	const answer = placed(askedOf(schedule), now, localZone());
	const next = answer.kind === "ok" ? nextAfter(answer.schedule, now) : 0;
	const clock = (type: "time" | "date" | "datetime-local", field: "time" | "until" | "at", label: string) => (
		<ValueRow
			control={
				<input
					aria-label={label}
					className={styles.clock}
					onChange={(event) => set({ [field]: event.currentTarget.value })}
					readOnly={readOnly}
					type={type}
					value={schedule[field]}
				/>
			}
			label={label}
		/>
	);
	return (
		<>
			<RowList data={{ "data-scheduled-pick": pick }}>
				<PickRow
					label={t("schedule")}
					onPick={readOnly ? undefined : (picked) => set({ pick: picked })}
					options={PICKS.map((value) => ({ value, label: t(value) }))}
					presentation="dropdown"
					value={pick}
				/>
				{pick === "once" ? clock("datetime-local", "at", t("when")) : null}
				{pick === "hourly" ? (
					<ValueRow
						control={
							<Input
								aria-label={t("minute")}
								inputMode="numeric"
								onValueChange={(value: string) => set({ minute: value.replace(/\D/g, "").slice(0, 2) })}
								readOnly={readOnly}
								value={schedule.minute}
							/>
						}
						label={t("minute")}
					/>
				) : null}
				{pick === "weekly" ? (
					<ValueRow
						control={
							<fieldset aria-label={t("days")} className={styles.days}>
								{[1, 2, 3, 4, 5, 6, 0].map((day) => {
									const on = schedule.days.includes(day);
									const days = on ? schedule.days.filter((one) => one !== day) : [...schedule.days, day];
									return (
										<Button
											aria-pressed={on}
											density="compact"
											// A week without a day would never run.
											disabled={readOnly || days.length === 0}
											hierarchy={on ? "secondary" : "tertiary"}
											key={day}
											onClick={() => set({ days })}
										>
											{dayName(day, locale)}
										</Button>
									);
								})}
							</fieldset>
						}
						label={t("days")}
					/>
				) : null}
				{pick === "daily" || pick === "weekdays" || pick === "weekly"
					? clock("time", "time", t("timeOfDay"))
					: null}
				{pick === "custom" ? (
					<ValueRow
						control={
							<Input
								aria-label={t("expressionLabel")}
								autoCapitalize="off"
								autoCorrect="off"
								onValueChange={(expression: string) => set({ expression })}
								readOnly={readOnly}
								spellCheck={false}
								value={schedule.expression}
							/>
						}
						description={t("expressionHint")}
						label={t("expressionLabel")}
					/>
				) : null}
				{pick === "manual" || pick === "once" ? null : (
					<>
						{clock("date", "until", t("ends"))}
						<ValueRow
							control={
								<Input
									aria-label={t("maxRuns")}
									data-scheduled-max-runs=""
									inputMode="numeric"
									onValueChange={(value: string) =>
										onMaxRuns?.(value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 4))
									}
									placeholder={t("noLimit")}
									readOnly={onMaxRuns === undefined}
									value={maxRuns}
								/>
							}
							description={t("maxRunsHint")}
							label={t("maxRuns")}
						/>
					</>
				)}
			</RowList>
			{next === 0 || !preview ? null : <RowNote>{t("nextRun", dateWords(next, locale))}</RowNote>}
			{pick === "manual" || schedule.timeZone === localZone() ? null : (
				<RowNote>{t("zoneNote", schedule.timeZone)}</RowNote>
			)}
		</>
	);
}

/** What a run's new session starts with: the place's session defaults until another is picked. */
function SessionRows({ draft, fallback = null, onChange, workspace }: FieldsProps) {
	const { t } = useMessages(messages);
	const held = useSessionModels(workspace, "new");
	const nearest = useNearestDefaults(workspace);
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	return (
		<>
			<RowList>
				<ModelPicker
					models={held.kind === "ready" ? held.rows : undefined}
					onChange={onChange === undefined ? undefined : (model) => onChange({ ...draft, model })}
					value={draft.model ?? defaults?.model ?? fallback}
					variant="rows"
				/>
				<ValueRow
					control={
						<LocationPicker
							look="row"
							onChange={onChange === undefined ? undefined : (location) => onChange({ ...draft, location })}
							preset={
								onChange === undefined
									? undefined
									: {
											title: messages.message("placeFolder"),
											value: defaults?.location ?? null,
											onPick: () => onChange({ ...draft, location: null }),
										}
							}
							takes="choice"
							// A folder the draft holds is one the picker placed, or the task's own.
							value={(draft.location as Task["location"]) ?? defaults?.location ?? null}
							workspace={workspace}
						/>
					}
					label={t("folder")}
				/>
				<CheckRow
					checked={draft.worktree}
					description={t("worktreeHint")}
					label={t("worktree")}
					onChange={onChange === undefined ? undefined : (worktree) => onChange({ ...draft, worktree })}
				/>
				<CheckRow
					checked={draft.tidy}
					description={t("tidyHint")}
					label={t("tidy")}
					onChange={onChange === undefined ? undefined : (tidy) => onChange({ ...draft, tidy })}
				/>
			</RowList>
			<ErrorLine text={held.kind === "failed" ? held.error : held.kind === "unavailable" ? held.why : undefined} />
		</>
	);
}
