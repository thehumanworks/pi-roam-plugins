import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CallSplitIcon,
	CloseSmallIcon,
	DownloadIcon,
	GroupIcon,
	HistoryIcon,
	ManageDialog,
	MoreHorizIcon,
	plugin,
	RedoIcon,
	SheetFrame,
	type ThingViewProps,
	UndoIcon,
	useAction,
	useLinks,
	useNarrowViewport,
	usePageSlot,
	usePublicHref,
	useSheet,
	ViewAgendaIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { Back } from "./app.tsx";
import { Automation } from "./automation.tsx";
import { Canvas } from "./canvas.tsx";
import { type AddKind, arrange, changeStep, connect, insert, move, newStep, remove, unlink } from "./commands.ts";
import { Graph, MAX_NODES, type Step, type WorkflowKind } from "./contract.ts";
import { beginSave, type Draft, type Drafts, finishSave, dirty as isDirty, load, restore, revise } from "./draft.ts";
import { allowed, runIssue, structuralIssue } from "./graph.ts";
import { Copy, RunForm, RunHistory } from "./runs.tsx";
import type { Live } from "./session.tsx";
import { AddMenu, Done, Inspector, Steps } from "./steps.tsx";
import s from "./workflows.module.css";

// Drafts survive Pi navigation, but are never written to browser storage or sent before Save.
const draftsSlot = plugin("nothumanwork.workflows").pageSlot<Drafts>("drafts", { initial: {} });

export function DraftWarning() {
	const [drafts] = usePageSlot(draftsSlot);
	const unsaved = Object.values(drafts).some(isDirty);
	useEffect(() => {
		if (!unsaved) return;
		const warn = (e: BeforeUnloadEvent) => e.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [unsaved]);
	return null;
}

export const READ = ["name", "saved", "history", "sessions"] as const;
export type EditorProps = ThingViewProps<typeof WorkflowKind, typeof READ>;

type Panel =
	| { kind: "step"; id: string }
	| { kind: "add"; after?: string }
	// `watch`: the step whose live session is open. Without it, the plain status shows.
	| { kind: "history"; run: string | null; watch?: string }
	| { kind: "run"; revision: number; graph: Graph }
	| { kind: "options" };
export function Editor(props: EditorProps) {
	return <Builder key={props.thing} {...props} />;
}

function Builder({ held, workspace, thing }: EditorProps) {
	const { saved, name, history, sessions } = held.data;
	const { edit, run, manage } = held.can;
	const links = useLinks();
	const publicHref = usePublicHref();
	const sheet = useSheet();
	const saving = useAction(edit),
		running = useAction(run);
	const [drafts, setDrafts] = usePageSlot(draftsSlot);
	const draft = drafts[thing];
	const setDraft = (next: Draft | undefined) => setDrafts((all) => ({ ...all, [thing]: next }));
	const [panel, setPanel] = useState<Panel | null>(null);
	const [error, setError] = useState("");
	const [mode, setMode] = useState<"canvas" | "steps" | null>(null);
	const [layout, setLayout] = useState(0);
	const root = useRef<HTMLDivElement>(null);
	const phone = useNarrowViewport();
	const [thin, setThin] = useState(false);
	useEffect(() => {
		const el = root.current;
		if (!el) return;
		const observer = new ResizeObserver((entries) => {
			const width = entries[0]?.contentRect.width;
			if (width) setThin(width < 760);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	const narrow = phone || thin;
	const view = mode ?? (narrow ? "steps" : "canvas");
	const current = load(draft, saved);
	useEffect(() => {
		if (draft && draft !== current) setDrafts((all) => (all[thing] === draft ? { ...all, [thing]: undefined } : all));
	}, [draft, current, setDrafts, thing]);
	const graph = current.graph;
	const issue = structuralIssue(graph) ?? checkValue(Graph, graph);
	const reason = issue ?? runIssue(graph);
	const dirty = isDirty(current);
	const pending = !!current.saving;
	const conflict = dirty && !pending && saved.revision !== current.base.revision;
	const editable = !!edit && !pending;
	const active = history.find((r) => r.state === "running");
	const selectedRun = panel?.kind === "history" ? (history.find((r) => r.run === panel.run) ?? history[0]) : active;
	const states = new Map(
		!dirty && selectedRun?.revision === saved.revision ? selectedRun.steps.map((r) => [r.id, r.state]) : [],
	);
	// Tied to its exact run. When that leaves the history, the panel falls back to a summary, never to another
	// run's session or its Stop.
	const watching = panel?.kind === "history" && selectedRun?.run === panel.run ? panel.watch : undefined;
	const watch = (run: string, step: string | undefined) =>
		show({ kind: "history", run, ...(step === undefined ? {} : { watch: step }) });
	const linked = new Set(sessions.filter((link) => link.run === selectedRun?.run).map((link) => link.step));
	const live: Live = {
		// As the states: a run of another revision, or edits since, say nothing about the steps on the board.
		sessions: states.size ? linked : new Set(),
		watching,
		onWatch: (step) => selectedRun && watch(selectedRun.run, step === watching ? undefined : step),
	};
	const selected = panel?.kind === "step" ? graph.nodes.find((n) => n.id === panel.id) : undefined;
	const close = () => {
		if (sheet.isOpen("tools")) sheet.close();
		setPanel(null);
	};
	const show = (next: Panel) => {
		setError("");
		setPanel(next);
		if (narrow || next.kind === "run" || next.kind === "options") {
			if (!sheet.isOpen("tools")) sheet.open("tools", { ended: () => setPanel(null) });
		}
	};
	const select = (id: string | null) => {
		if (id === null) {
			if (panel?.kind === "step") close();
		} else show({ kind: "step", id });
	};
	function commit(next: Graph, group?: string) {
		if (!editable) return;
		setError("");
		setDraft(revise(current, next, group));
	}
	function wire(next: Graph) {
		const failure = structuralIssue(next);
		if (failure) {
			setError(failure);
			return;
		}
		commit(next);
	}
	function update(node: Step) {
		const before = graph.nodes.find((n) => n.id === node.id);
		const modified = Object.keys({ ...before, ...node }).find(
			(field) => Reflect.get(before ?? {}, field) !== Reflect.get(node, field),
		);
		const next = changeStep(graph, node);
		// Changing text to image may invalidate a path to a text-only output.
		if (node.kind === "input" && node.type === "image") {
			next.edges = next.edges.filter(
				(e) => e.from !== node.id || next.nodes.some((to) => to.id === e.to && allowed(node, to)),
			);
		}
		commit(next, `${node.id}:${modified}`);
	}
	function add(kind: AddKind) {
		const node = newStep(graph, kind);
		const next = insert(graph, node, panel?.kind === "add" ? panel.after : undefined);
		const problem = structuralIssue(next);
		if (problem) {
			setError(problem);
			return;
		}
		commit(next);
		show({ kind: "step", id: node.id });
	}
	function undo(action: "undo" | "redo") {
		setDraft(restore(current, action));
		setError("");
	}
	function reset() {
		setDraft(undefined);
		setError("");
		close();
		setLayout((x) => x + 1);
	}
	async function save() {
		if (!edit || !dirty || issue || conflict || pending) return;
		setDraft(beginSave(current));
		const result = await saving.run((ctx) => edit.save({ revision: current.base.revision, graph }, ctx));
		setDrafts((all) => finishSave(all, thing, graph, result.kind === "done" ? result.value : undefined));
		setError(result.kind === "failed" ? result.error : "");
	}
	function review() {
		show({ kind: "history", run: active?.run ?? null });
	}
	async function stop(id: string) {
		if (!run) return;
		const result = await running.run((ctx) => run.cancel({ run: id }, ctx));
		if (result.kind === "failed") setError(result.error);
	}
	const launch = () => show({ kind: "run", graph, revision: saved.revision });
	const canvas = view === "canvas";
	const startAdd = (after?: string) => show({ kind: "add", after });
	const hasRoom = graph.nodes.length < MAX_NODES;
	const overlay = sheet.isOpen("tools");
	const editControls = edit && (
		<div className={s.actions}>
			<button
				type="button"
				className={narrow ? s.secondary : s.iconButton}
				aria-label="Undo"
				title="Undo"
				disabled={!editable || !current.past.length}
				onClick={() => undo("undo")}
			>
				<UndoIcon />
				{narrow && "Undo"}
			</button>
			<button
				type="button"
				className={narrow ? s.secondary : s.iconButton}
				aria-label="Redo"
				title="Redo"
				disabled={!editable || !current.future.length}
				onClick={() => undo("redo")}
			>
				<RedoIcon />
				{narrow && "Redo"}
			</button>
			{canvas && (
				<button
					type="button"
					className={s.quiet}
					disabled={!editable}
					onClick={() => {
						if (graph.nodes.some((n) => n.position)) commit(arrange(graph));
						setLayout((x) => x + 1);
					}}
				>
					Arrange
				</button>
			)}
		</div>
	);
	const title =
		panel?.kind === "run"
			? "Run workflow"
			: panel?.kind === "add"
				? "Add a step"
				: panel?.kind === "options"
					? "Workflow details"
					: panel?.kind === "history"
						? "Your runs"
						: "Step settings";
	const controls =
		panel?.kind === "step" && selected ? (
			<Inspector
				key={selected.id}
				node={selected}
				workspace={workspace}
				editable={editable}
				graph={graph}
				onChange={update}
				onGraph={wire}
				onDelete={() => {
					commit(remove(graph, selected.id));
					close();
				}}
				automation={
					selected.kind === "trigger" && (selected.mode === "schedule" || selected.mode === "webhook") ? (
						<Automation workflow={thing} key={saved.revision} saved={saved} dirty={dirty} manage={manage} />
					) : undefined
				}
			/>
		) : panel?.kind === "add" ? (
			<AddMenu from={graph.nodes.find((n) => n.id === panel.after)} add={add} />
		) : panel?.kind === "options" ? (
			<div className={s.form}>
				<strong>{name}</strong>
				{narrow && editControls}
				<p>
					Sharing the link doesn’t grant access. Use Share to manage who can view, run or edit the saved workflow.
				</p>
				<div className={s.stack}>
					{publicHref && (
						<Copy value={publicHref(links.href({ kind: "thing", workspace, thing }))} label="Copy link" />
					)}
					<a
						className={s.secondary}
						data-settings=""
						href={links.href({ kind: "thing", workspace, thing }, { kind: "settings" })}
					>
						Workflow settings
					</a>
				</div>
				<strong>Export {dirty ? "your edits" : "the definition"}</strong>
				<p>
					Includes prompts, model choices and saved defaults. Excludes run history, permissions and webhook
					credentials. {issue && "Your draft needs corrections before it can be imported."}
				</p>
				<button className={s.secondary} type="button" onClick={() => download(name, graph)}>
					<DownloadIcon /> Export JSON
				</button>
				<details>
					<summary>View definition</summary>
					<pre className={s.code}>{JSON.stringify(graph, null, 2)}</pre>
				</details>
				{dirty && (
					<button className={s.danger} type="button" disabled={pending} onClick={reset}>
						Discard my edits
					</button>
				)}
			</div>
		) : panel?.kind === "run" && run ? (
			<RunForm
				workspace={workspace}
				graph={panel.graph}
				revision={panel.revision}
				pending={running.pending}
				onRun={async (args) => {
					const result = await running.run((ctx) => run.runNow(args, ctx));
					if (result.kind === "failed") return result.error;
					if (result.kind === "done") {
						const id = result.value.run;
						if (narrow) setPanel({ kind: "history", run: id });
						else {
							sheet.close();
							setPanel({ kind: "history", run: id });
						}
					}
					return undefined;
				}}
			/>
		) : panel?.kind === "history" ? (
			<RunHistory
				runs={history}
				sessions={sessions}
				watching={watching}
				onWatch={watch}
				selected={panel.run}
				onChoose={(id) => setPanel({ kind: "history", run: id })}
				onClose={overlay ? undefined : close}
				onCancel={run ? stop : undefined}
				pending={running.pending}
			/>
		) : null;
	const panelVisible = panel && (selected || panel.kind === "add" || panel.kind === "history");
	const warning =
		error ||
		(!overlay && conflict ? "The saved workflow changed. Export your edits in Details before reloading." : "");
	return (
		<div className={s.editor} data-editor="" ref={root}>
			<div className={s.head}>
				<div className={s.name}>
					<Back />
					<div className={s.grow}>
						<strong title={name}>{name}</strong>
						<small data-saved="">
							{dirty ? "Unsaved changes" : `Saved · v${saved.revision}`}
							{saved.enabled ? " · Active" : ""}
						</small>
					</div>
				</div>
				<div className={s.actions}>
					<button
						type="button"
						aria-label="Workflow details"
						className={s.iconButton}
						title="Workflow details"
						onClick={() => show({ kind: "options" })}
					>
						<MoreHorizIcon />
					</button>
					<button
						type="button"
						data-share=""
						className={s.quiet}
						title="Share"
						aria-label="Share"
						onClick={() => sheet.open("share")}
					>
						<GroupIcon />
						<span className={s.collapse}>Share</span>
					</button>
					{edit && (
						<button
							type="button"
							data-save=""
							className={s.secondary}
							disabled={!!issue || !dirty || conflict || pending}
							onClick={() => void save()}
						>
							{pending ? "Saving…" : "Save"}
						</button>
					)}
					{run && (
						<button
							type="button"
							className={s.primary}
							data-run=""
							disabled={!active && (!!reason || dirty || pending || conflict)}
							title={active ? "Show current run" : dirty ? "Save before running" : (reason ?? "Run workflow")}
							onClick={active ? review : launch}
						>
							<span aria-hidden="true" className={s.play} />
							{active ? "Running" : "Run"}
						</button>
					)}
				</div>
			</div>
			<div className={s.toolbar}>
				<div className={s.segment}>
					<button type="button" aria-pressed={canvas} onClick={() => setMode("canvas")} data-mode="canvas">
						<CallSplitIcon />
						Canvas
					</button>
					<button type="button" aria-pressed={!canvas} onClick={() => setMode("steps")} data-mode="steps">
						<ViewAgendaIcon />
						Steps
					</button>
				</div>
				{!narrow && editControls}
				<div className={s.push} />
				<button
					className={s.quiet}
					type="button"
					data-history=""
					onClick={review}
					aria-label="Run history"
					title="Run history"
				>
					<HistoryIcon />
					<span className={s.collapse}>Runs</span>
				</button>
				{edit && (
					<button
						className={s.secondary}
						type="button"
						disabled={!editable || !hasRoom}
						onClick={() => startAdd(selected?.id)}
						data-add-step=""
					>
						<AddIcon />
						Add step
					</button>
				)}
			</div>
			{warning && (
				<div role="alert" className={s.error}>
					{warning}{" "}
					{conflict && (
						<button className={s.quiet} type="button" onClick={reset}>
							Reload saved
						</button>
					)}
				</div>
			)}
			{dirty && saved.enabled && (
				<div className={s.notice}>
					Saving will turn off automatic runs. Review the trigger to enable them again.
				</div>
			)}
			<div className={s.body}>
				<div className={s.stage}>
					{canvas ? (
						<Canvas
							key={layout}
							graph={graph}
							selected={selected?.id ?? null}
							editable={editable}
							states={states}
							live={live}
							onSelect={select}
							onInsert={startAdd}
							onMove={(positions) => commit(move(graph, positions))}
							onConnect={(edge) => wire(connect(graph, edge))}
							onDisconnect={(edge) => commit(unlink(graph, edge))}
						/>
					) : (
						<Steps
							graph={graph}
							selected={selected?.id ?? null}
							editable={editable}
							states={states}
							live={live}
							onSelect={select}
							onInsert={startAdd}
						/>
					)}
					<div className={s.bottom}>
						<output data-issue={!!reason}>
							{reason ?? (dirty ? "Save before running." : `Ready · ${graph.nodes.length} steps`)}
						</output>
						{!reason && canvas && editable && (
							<span className={s.collapse}>Select a step to edit · Drag to move · Tap two ports to connect</span>
						)}
					</div>
				</div>
				{panelVisible && !overlay && !narrow && (
					<aside className={s.rail} data-wide={panel.kind === "history"}>
						{panel.kind !== "history" && (
							<div className={s.panelTitle}>
								<h2>{title}</h2>
								<button type="button" className={s.iconButton} aria-label="Close panel" onClick={close}>
									<CloseSmallIcon />
								</button>
							</div>
						)}
						{controls}
					</aside>
				)}
			</div>
			{overlay && (
				<SheetFrame title={title} onClose={close}>
					{controls}
					{error && (
						<div role="alert" className={s.error}>
							{error}
						</div>
					)}
					{panel?.kind === "step" && (
						<div className={s.done}>
							<Done onDone={close} />
						</div>
					)}
				</SheetFrame>
			)}
			{sheet.isOpen("share") && <ManageDialog onClose={sheet.close} workspace={workspace} thing={thing} />}
		</div>
	);
}

function download(name: string, graph: Graph) {
	const url = URL.createObjectURL(new Blob([JSON.stringify(graph)], { type: "application/json" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = `${name.replace(/[^\p{L}\p{N} _-]/gu, "_")}.json`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
