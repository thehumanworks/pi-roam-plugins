import { PI_WORKSPACE, type Static } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	type AppProps,
	ArrowBackIcon,
	CallSplitIcon,
	ChevronRightIcon,
	ErrorLine,
	HostedView,
	type MakeProps,
	NotAvailable,
	SheetFrame,
	UploadFileIcon,
	useAction,
	useLinks,
	useMakeIn,
	useMakeState,
	useSelection,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { imported } from "./commands.ts";
import {
	EveryWorkflow,
	type Graph,
	MAX_GRAPH_BYTES,
	WorkflowKind,
	type WorkflowSummary,
	WorkflowsApp,
} from "./contract.ts";
import { type Example, example, examples, titles } from "./examples.ts";
import { structuralIssue } from "./graph.ts";
import { StepIcon } from "./icons.tsx";
import s from "./workflows.module.css";

const descriptions: Record<Example, string> = {
	basic: "Send text to a result. No model required.",
	brief: "Turn meeting notes into a concise brief.",
	extract: "Read an agent’s reply as structured JSON.",
	chat: "Translate a message from a Pi chat.",
};

export function Workflows({ focus, route }: AppProps) {
	return focus === null ? (
		<Library />
	) : (
		<HostedView
			target={focus}
			piece={route.inner}
			onPiece={(piece, how) => (how === "push" ? route.go(undefined, piece) : route.replace(undefined, piece))}
		/>
	);
}

const MAKES = ["info", "makes"] as const;
function Library() {
	const selection = useSelection(EveryWorkflow, { workspace: PI_WORKSPACE });
	const place = useWorkspace(PI_WORKSPACE, MAKES);
	const global = place.kind === "ready" ? place.held.data : undefined;
	const workspace = global?.info.workspace;
	const allowed = global?.makes.includes(WorkflowKind.name);
	const links = useLinks();
	const sheet = useSheet();
	const make = useMakeIn();
	const create = useAction();
	const more = useAction();
	const [choice, setChoice] = useState<{ name: string; graph: Graph }>(() => ({
		name: titles.basic,
		graph: example("basic"),
	}));
	const [error, setError] = useState("");
	const start = (kind?: Example) => {
		setError("");
		setChoice(
			kind
				? { name: titles[kind], graph: example(kind) }
				: {
						name: "Untitled workflow",
						graph: {
							version: 1,
							nodes: [{ id: "start", kind: "trigger", mode: "manual", label: "Manual start" }],
							edges: [],
						},
					},
		);
		sheet.open("create");
	};
	async function submit() {
		if (!workspace || !choice.name.trim()) return;
		const result = await create.run((ctx) =>
			make(workspace, WorkflowKind, { name: choice.name.trim(), input: { graph: choice.graph } }, ctx),
		);
		if (result.kind === "done") {
			links.open({ kind: "thing", workspace, thing: result.value.thing }, { kind: "app", app: WorkflowsApp });
		} else if (result.kind === "failed") setError(result.error);
	}
	const rows = selection.kind === "ready" ? selection.rows : [];
	return (
		<div className={s.library} data-workflow-library="">
			<div className={s.libraryBody} data-has-workflows={rows.length > 0}>
				<div className={s.libraryHead}>
					<div>
						<h1>Workflows</h1>
						<p>Connect inputs, Pi agents and outputs.</p>
					</div>
					{allowed && (
						<button type="button" className={s.primary} onClick={() => start()} data-new-workflow="">
							<AddIcon /> New workflow
						</button>
					)}
				</div>
				{allowed && (
					<section className={s.starters}>
						<div className={s.sectionTitle}>
							<h2>Start with a template</h2>
							<button
								className={s.quiet}
								type="button"
								onClick={() => {
									setError("");
									sheet.open("import");
								}}
							>
								<UploadFileIcon /> Import
							</button>
						</div>
						<div className={s.templates}>
							{examples.map((kind) => (
								<button
									key={kind}
									type="button"
									className={s.template}
									data-template={kind}
									onClick={() => start(kind)}
								>
									<Preview graph={example(kind)} />
									<strong>{titles[kind]}</strong>
									<span>{descriptions[kind]}</span>
								</button>
							))}
						</div>
					</section>
				)}
				<section>
					<div className={s.sectionTitle}>
						<h2>Saved workflows</h2>
					</div>
					{selection.kind === "unavailable" ? <NotAvailable /> : null}
					{selection.kind === "failed" ? <ErrorLine text={selection.error} /> : null}
					{selection.kind === "ready" && rows.length === 0 && (
						<div className={s.empty}>
							<CallSplitIcon />
							<strong>No workflows yet</strong>
							<p>
								{allowed
									? "Pick a template above, or ask Pi to build one in a chat."
									: "Ask a workspace editor to share a workflow with you."}
							</p>
						</div>
					)}
					<div className={s.savedList}>
						{rows.map((row) => {
							const summary = row.summary as Static<typeof WorkflowSummary.schema> | null;
							return (
								<a
									key={row.row}
									className={s.savedRow}
									data-workflow-row={row.row}
									href={links.href(
										{ kind: "thing", workspace: row.parent, thing: row.row },
										{ kind: "app", app: WorkflowsApp },
									)}
								>
									<span className={s.logo}>
										<CallSplitIcon />
									</span>
									<span className={s.grow}>
										<strong>{row.name}</strong>
										<small>{summary ? `${summary.steps} steps · ${summary.mode}` : "Workflow"}</small>
									</span>
									{summary && (
										<span className={s.pill} data-tone={summary.enabled ? "success" : ""}>
											{summary.enabled ? "Active" : summary.ready ? "Ready" : "Draft"}
										</span>
									)}
									<ChevronRightIcon />
								</a>
							);
						})}
					</div>
					{selection.kind === "ready" && selection.moreAfter && (
						<button
							type="button"
							className={s.quiet}
							disabled={more.pending}
							onClick={() => void more.run((ctx) => selection.more(ctx))}
						>
							Show more
						</button>
					)}
					<ErrorLine text={more.error} />
				</section>
			</div>
			{sheet.isOpen("create") && (
				<SheetFrame title="New workflow" onClose={sheet.close}>
					<form
						className={s.form}
						onSubmit={(e) => {
							e.preventDefault();
							void submit();
						}}
					>
						<label className={s.field}>
							Workflow name
							<input
								data-workflow-name=""
								type="text"
								value={choice.name}
								onChange={(e) => setChoice({ ...choice, name: e.currentTarget.value })}
								maxLength={200}
								onFocus={(e) => e.currentTarget.select()}
							/>
						</label>
						<div>
							<Preview graph={choice.graph} />
							<p>
								{choice.graph.nodes.length === 1
									? "Start with a manual trigger and add your own steps."
									: `${choice.graph.nodes.length} steps.`}{" "}
								Saved in Global. Automatic runs start off.
							</p>
						</div>
						{error && (
							<div role="alert" className={s.error}>
								{error}
							</div>
						)}
						<button
							data-create-workflow=""
							className={s.primary}
							type="submit"
							disabled={create.pending || !choice.name.trim()}
						>
							Create workflow
						</button>
					</form>
				</SheetFrame>
			)}
			{sheet.isOpen("import") && (
				<SheetFrame title="Import workflow" onClose={sheet.close}>
					<div className={s.form}>
						<p>
							Choose a workflow JSON file. Review its prompts and model choices before running it. Importing
							never starts a run.
						</p>
						<label className={s.field}>
							Workflow file
							<input
								type="file"
								accept=".json,application/json"
								onChange={async (e) => {
									const file = e.currentTarget.files?.[0];
									if (!file) return;
									try {
										if (file.size > MAX_GRAPH_BYTES * 2) throw new Error("Choose a JSON file up to 256 KiB.");
										const graph = imported(await file.text());
										setChoice({ name: file.name.replace(/\.json$/i, "").slice(0, 200), graph });
										setError("");
										sheet.open("create");
									} catch (err) {
										setError(err instanceof Error ? err.message : "The file could not be read.");
									}
								}}
							/>
						</label>
						{error && (
							<div role="alert" className={s.error}>
								{error}
							</div>
						)}
					</div>
				</SheetFrame>
			)}
		</div>
	);
}
function Preview({ graph }: { graph: Graph }) {
	return (
		<span className={s.preview} aria-hidden="true">
			{graph.nodes.slice(0, 5).map((step) => (
				<span key={step.id} className={s.mark} data-kind={step.kind}>
					<StepIcon kind={step.kind} />
				</span>
			))}
		</span>
	);
}

export function WorkflowMake({ prefill, blocked, onState }: MakeProps<{ graph: Graph }>) {
	const [initial] = useState(prefill?.graph);
	const [selected, setSelected] = useState<Example | "custom">(initial ? "custom" : "basic");
	const graph = useMemo(
		() => (selected === "custom" ? (initial ?? example("basic")) : example(selected)),
		[selected, initial],
	);
	const issue = structuralIssue(graph);
	const name = selected === "custom" ? "Workflow" : titles[selected];
	useMakeState(
		onState,
		() => (issue ? { kind: "missing", name, line: issue } : { kind: "ready", name, input: { graph } }),
		[name, issue, graph],
	);
	return (
		<div className={s.form} inert={blocked}>
			<label className={s.field}>
				Starting point
				<select value={selected} onChange={(e) => setSelected(e.currentTarget.value as Example)}>
					{initial && <option value="custom">Proposed workflow</option>}
					{examples.map((kind) => (
						<option key={kind} value={kind}>
							{titles[kind]}
						</option>
					))}
				</select>
			</label>
			<Preview graph={graph} />
			{selected === "custom" ? (
				<pre className={s.code}>{JSON.stringify(graph, null, 2)}</pre>
			) : (
				<p>{descriptions[selected]}</p>
			)}
			<p>Automatic runs are off until an admin enables them.</p>
		</div>
	);
}

export function Back() {
	return (
		<a className={s.iconButton} href={`/?app=${WorkflowsApp}`} title="All workflows" aria-label="All workflows">
			<ArrowBackIcon />
		</a>
	);
}
