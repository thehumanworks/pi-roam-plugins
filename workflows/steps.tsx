import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	CheckIcon,
	ChevronRightIcon,
	CloseSmallIcon,
	DeleteIcon,
	RowList,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useState } from "react";
import { type AddKind, addKinds, agentSummary, connect, stepsOf, unlink } from "./commands.ts";
import { allowed, providesPrompt, sourcesOf, structuralIssue } from "./graph.ts";
import { StepIcon } from "./icons.tsx";
import { type Agent, type Graph, type Input, MAX_TEXT, type Output, type Step, type Trigger } from "./schema.ts";
import { type Live, SessionToggle } from "./session.tsx";
import s from "./workflows.module.css";

const modes = { manual: "Manual", chat: "Chat", schedule: "Schedule", webhook: "Webhook" };
const notes = {
	manual: "Start with Run, or ask Pi to run this workflow.",
	chat: "Ask Pi to run this workflow with a message. Only explicit agent calls start a run, not every chat message.",
	schedule:
		"Run every few minutes, hours or days while Pi is awake. Missed intervals catch up once. Overlaps are skipped.",
	webhook:
		"Deliver text or JSON to a dedicated HTTP endpoint. The sender cannot choose the workflow, model or destination.",
};
const types = { text: "Text", image: "Image", file: "Text file" };

function summary(node: Step, sources: Step[]) {
	switch (node.kind) {
		case "trigger":
			return modes[node.mode] + (node.mode === "schedule" ? ` · every ${node.everyMinutes ?? "?"} min` : "");
		case "input":
			return types[node.type] + (node.type !== "text" || !node.text ? " · supplied at run time" : ` · ${node.text}`);
		case "agent":
			return agentSummary(node, sources);
		case "output":
			return node.format === "json" ? `JSON ${node.pointer ?? ""}` : "Text";
	}
}
type BoardProps = {
	graph: Graph;
	editable: boolean;
	selected: string | null;
	onSelect: (id: string) => void;
	onInsert: (id: string) => void;
	states: ReadonlyMap<string, string>;
	live: Live;
};
export function Steps({ graph, editable, selected, onSelect, onInsert, states, live }: BoardProps) {
	const rows = stepsOf(graph);
	return (
		<div className={s.steps} data-workflow-steps="">
			<ol>
				{rows.map((node, index) => {
					const sources = sourcesOf(graph, node.id);
					const from = sources.map((n) => n.label).join(", ");
					const showsSource =
						node.kind === "agent" && !node.prompt.trim() && sources.length === 1 && sources.some(providesPrompt);
					const status = states.get(node.id);
					return (
						<li key={node.id}>
							<div className={s.cardRow} data-selected={selected === node.id}>
								<button className={s.step} data-step={node.id} type="button" onClick={() => onSelect(node.id)}>
									<span className={s.mark} data-kind={node.kind}>
										<StepIcon kind={node.kind} />
									</span>
									<span className={s.grow}>
										<span className={s.kind}>
											{index + 1} · {node.kind}
										</span>
										<strong>{node.label}</strong>
										<small>{summary(node, sources)}</small>
										{node.kind !== "trigger" && !showsSource && (
											<small>{from ? `From ${from}` : "Not connected"}</small>
										)}
									</span>
									{status && status !== "pending" && (
										<span className={s.dot} title={status} data-status={status} />
									)}
									<ChevronRightIcon />
								</button>
							</div>
							{live.sessions.has(node.id) && (
								<SessionToggle
									step={node.id}
									label={node.label}
									running={status === "running"}
									open={live.watching === node.id}
									onToggle={() => live.onWatch(node.id)}
								/>
							)}
							{node.kind !== "output" && editable && (
								<button
									className={s.after}
									aria-label={`Add step after ${node.label}`}
									type="button"
									onClick={() => onInsert(node.id)}
								>
									<AddIcon />
								</button>
							)}
						</li>
					);
				})}
			</ol>
		</div>
	);
}
const kinds = {
	input: ["Input", "Ask for text, an image or a UTF-8 file."],
	agent: ["Pi agent", "Use connected text as the prompt or add instructions."],
	output: ["Output", "Return text or select a value from JSON."],
} as const;
function addHint(from?: Step) {
	if (from?.kind === "output")
		return `“${from.label}” ends this branch. Insert a Pi agent before it or select an earlier step for more options.`;
	if (from?.kind === "input" && from.type === "image")
		return `Only a Pi agent can read “${from.label}”. Choose a model with vision to turn the image into text.`;
	const where = from ? `Add after “${from.label}”.` : "Add to the current workflow.";
	return `${where} Inputs always start at the trigger. You can edit connections in the step.`;
}
export function AddMenu({ from, add }: { from: Step | undefined; add: (kind: AddKind) => void }) {
	return (
		<div className={s.form}>
			<p>{addHint(from)}</p>
			{addKinds(from).map((kind) => (
				<button key={kind} className={s.choice} data-add={kind} type="button" onClick={() => add(kind)}>
					<span className={s.mark} data-kind={kind}>
						<StepIcon kind={kind} />
					</span>
					<span className={s.grow}>
						<strong>{kinds[kind][0]}</strong>
						<small>{kinds[kind][1]}</small>
					</span>
					<ChevronRightIcon />
				</button>
			))}
		</div>
	);
}

type InspectProps = {
	node: Step;
	workspace: WorkspaceId;
	graph: Graph;
	editable: boolean;
	onChange: (step: Step) => void;
	onGraph: (graph: Graph) => void;
	onDelete: () => void;
	automation?: ReactNode;
};
export function Inspector({ node, graph, workspace, editable, onChange, onGraph, onDelete, automation }: InspectProps) {
	return (
		<div className={s.form} data-inspect={node.id}>
			<div className={s.nodeHead}>
				<span className={s.mark} data-kind={node.kind}>
					<StepIcon kind={node.kind} />
				</span>
				<span className={s.kind}>
					{node.kind}
					{node.id !== node.kind ? ` · ${node.id}` : ""}
				</span>
			</div>
			<label className={s.field}>
				Step name
				<input
					type="text"
					data-step-name=""
					value={node.label}
					maxLength={80}
					readOnly={!editable}
					onChange={(e) => onChange({ ...node, label: e.currentTarget.value })}
				/>
			</label>
			{node.kind === "trigger" && <TriggerFields node={node} editable={editable} onChange={onChange} />}
			{node.kind === "input" && <InputFields node={node} editable={editable} onChange={onChange} />}
			{node.kind === "agent" && (
				<AgentFields
					node={node}
					sources={sourcesOf(graph, node.id)}
					workspace={workspace}
					editable={editable}
					onChange={onChange}
				/>
			)}
			{node.kind === "output" && <OutputFields node={node} editable={editable} onChange={onChange} />}
			{automation}
			<Connections node={node} graph={graph} editable={editable} change={onGraph} />
			{editable && node.kind !== "trigger" && (
				<button type="button" className={s.danger} data-remove-step="" onClick={onDelete}>
					<DeleteIcon /> Delete step
				</button>
			)}
		</div>
	);
}

function Connections({
	node,
	graph,
	editable,
	change,
}: {
	node: Step;
	graph: Graph;
	editable: boolean;
	change: (graph: Graph) => void;
}) {
	const [choice, setChoice] = useState("");
	const edges = graph.edges.filter((e) => e.from === node.id || e.to === node.id);
	const options = graph.nodes.flatMap((other) =>
		[true, false].flatMap((incoming) => {
			const [source, dest] = incoming ? [other, node] : [node, other];
			if (!source || !dest || !allowed(source, dest)) return [];
			const edge = { from: source.id, to: dest.id };
			if (structuralIssue(connect(graph, edge))) return [];
			return [
				{ edge, key: `${edge.from}:${edge.to}`, label: `${incoming ? "From" : "To"} ${other.label} · ${other.id}` },
			];
		}),
	);
	const selected = options.find((item) => item.key === choice);
	return (
		<div className={s.stack}>
			<strong>Connections</strong>
			{edges.length === 0 && <p>No connections yet.</p>}
			{edges.map((edge) => {
				const incoming = edge.to === node.id;
				const other = graph.nodes.find((n) => n.id === (incoming ? edge.from : edge.to));
				return other ? (
					<div className={s.connection} key={`${edge.from}:${edge.to}`}>
						<span className={s.mark} data-kind={other.kind}>
							<StepIcon kind={other.kind} />
						</span>
						<span className={s.grow}>
							<small>
								{incoming ? "From" : "To"} · {other.id}
							</small>
							<strong>{other.label}</strong>
						</span>
						{editable && (
							<button
								type="button"
								className={s.iconButton}
								title={`Disconnect ${other.label}`}
								aria-label={`Disconnect ${other.label}`}
								onClick={() => change(unlink(graph, edge))}
							>
								<CloseSmallIcon />
							</button>
						)}
					</div>
				) : null;
			})}
			{editable && options.length > 0 && (
				<div className={s.row}>
					<select
						className={s.select}
						value={selected?.key ?? ""}
						onChange={(e) => setChoice(e.currentTarget.value)}
						aria-label="Connect step"
					>
						<option value="">Select a step…</option>
						{options.map((item) => (
							<option key={item.key} value={item.key}>
								{item.label}
							</option>
						))}
					</select>
					<button
						type="button"
						className={s.secondary}
						disabled={!selected}
						data-connect=""
						onClick={() => {
							if (selected) {
								change(connect(graph, selected.edge));
								setChoice("");
							}
						}}
					>
						Connect
					</button>
				</div>
			)}
		</div>
	);
}

type Fields<T> = { node: T; editable: boolean; onChange: (node: T) => void };
function TriggerFields({ node, editable, onChange }: Fields<Trigger>) {
	return (
		<>
			<label className={s.field}>
				Start from
				<select
					disabled={!editable}
					value={node.mode}
					data-trigger=""
					onChange={(e) => {
						const mode = e.currentTarget.value as Trigger["mode"];
						const { everyMinutes: _old, ...rest } = node;
						const label =
							node.label === "Manual start" || Object.values(modes).includes(node.label)
								? modes[mode]
								: node.label;
						onChange(mode === "schedule" ? { ...rest, mode, label, everyMinutes: 60 } : { ...rest, mode, label });
					}}
				>
					{Object.entries(modes).map(([key, label]) => (
						<option key={key} value={key}>
							{label}
						</option>
					))}
				</select>
			</label>
			{node.mode === "schedule" && (
				<label className={s.field}>
					Interval in minutes
					<input
						type="number"
						readOnly={!editable}
						value={node.everyMinutes ?? ""}
						min={1}
						max={43200}
						inputMode="numeric"
						onChange={(e) => {
							const { everyMinutes: _old, ...other } = node;
							const n = e.currentTarget.valueAsNumber;
							onChange(Number.isInteger(n) && n >= 1 && n <= 43200 ? { ...other, everyMinutes: n } : other);
						}}
					/>
				</label>
			)}
			<p>
				{notes[node.mode]} Connect directly to an agent or output to pass the{" "}
				{node.mode === "schedule" ? "start time" : "event text"}.
			</p>
		</>
	);
}
function InputFields({ node, editable, onChange }: Fields<Input>) {
	return (
		<>
			<label className={s.field}>
				Input type
				<select
					disabled={!editable}
					value={node.type}
					data-input-type=""
					onChange={(e) => {
						const type = e.currentTarget.value as Input["type"];
						const { text: _text, ...rest } = node;
						onChange({
							...rest,
							type,
							label: ["Text input", "Image", "Text file"].includes(node.label) ? types[type] : node.label,
						});
					}}
				>
					{Object.entries(types).map(([type, label]) => (
						<option key={type} value={type}>
							{label}
						</option>
					))}
				</select>
			</label>
			{node.type === "text" ? (
				<>
					<label className={s.field}>
						Default text
						<textarea
							rows={5}
							data-default=""
							readOnly={!editable}
							value={node.text ?? ""}
							placeholder="Ask each time"
							maxLength={MAX_TEXT}
							onChange={(e) => onChange({ ...node, text: e.currentTarget.value })}
						/>
					</label>
					<p>
						People and agents who can read this workflow see this default. Leave it empty for private run inputs.
					</p>
				</>
			) : (
				<p>
					{node.type === "image"
						? "An image up to 1 MiB (PNG, JPEG or WebP). Connect it to an agent with vision."
						: "A UTF-8 text file up to 32 KiB. Pi reads its contents, not its path."}{" "}
					Choose a file for each run.
				</p>
			)}
		</>
	);
}
const INFO = ["info"] as const;
function promptPreview(source: Step) {
	if (source.kind === "agent") return "Agent reply at run time";
	if (source.kind === "trigger") {
		switch (source.mode) {
			case "chat":
				return "Chat message at run time";
			case "webhook":
				return "Webhook body at run time";
			case "manual":
				return "Context · Optional event text";
			case "schedule":
				return "Context · Scheduled start time or test event";
		}
	}
	if (source.kind === "input") {
		if (source.type === "image") return "Attachment · Image supplied at run time";
		if (source.type === "file") return "File contents at run time";
		return source.text?.trim() ? source.text : "Text supplied at run time";
	}
	return "";
}

function AgentFields({
	node,
	sources,
	workspace,
	editable,
	onChange,
}: Fields<Agent> & { workspace: WorkspaceId; sources: Step[] }) {
	const place = useWorkspace(workspace, INFO);
	const inSession = place.kind === "ready" && place.held.data.info.kind === SessionWorkspace.name;
	const models = useSessionModels(workspace, inSession ? "own" : "new");
	const nearest = useNearestDefaults(workspace);
	const fallback = !inSession && nearest.kind === "ready" ? nearest.defaults?.model : null;
	const linked = sources.some(providesPrompt);
	return (
		<>
			{sources.length > 0 && (
				<div className={s.promptSources} data-prompt-sources="">
					<strong>{linked && !node.prompt.trim() ? "Prompt from" : "Connected inputs"}</strong>
					{sources.map((source) => (
						<div key={source.id} className={s.promptSource}>
							<span className={s.mark} data-kind={source.kind}>
								<StepIcon kind={source.kind} />
							</span>
							<span className={s.grow}>
								<strong title={source.id}>
									{source.label}
									{sources.length > 1 ? ` · ${source.id}` : ""}
								</strong>
								<small>{promptPreview(source)}</small>
							</span>
						</div>
					))}
				</div>
			)}
			<label className={s.field}>
				{linked ? "Instructions (optional)" : "Instructions"}
				<textarea
					rows={linked ? 3 : 5}
					data-prompt=""
					readOnly={!editable}
					maxLength={12000}
					value={node.prompt}
					placeholder={linked ? "Leave blank to use the connected text." : "What should the agent do?"}
					onChange={(e) => onChange({ ...node, prompt: e.currentTarget.value })}
				/>
			</label>
			<p>
				{sources.length > 1
					? "Pi sends instructions first, then connected values in step ID order. "
					: linked &&
						(node.prompt.trim()
							? "Pi sends your instructions before the connected text. "
							: "Pi uses the connected text for this run as the prompt. ")}
				Each agent starts with fresh history and the execution session’s tools and permissions.
			</p>
			<label className={s.field}>
				System prompt (optional)
				<textarea
					rows={3}
					readOnly={!editable}
					maxLength={8000}
					value={node.system ?? ""}
					placeholder="Set a role, style or constraint…"
					onChange={(e) => onChange({ ...node, system: e.currentTarget.value })}
				/>
			</label>
			<div className={s.stack}>
				<RowList>
					<ModelPicker
						models={models.kind === "ready" ? models.rows : undefined}
						value={node.model ?? fallback ?? null}
						variant="rows"
						onChange={editable ? (model) => onChange({ ...node, model }) : undefined}
					/>
				</RowList>
				{node.model && editable ? (
					<button
						className={s.quiet}
						type="button"
						onClick={() => {
							const { model: _model, ...rest } = node;
							onChange(rest);
						}}
					>
						Use session default
					</button>
				) : (
					<p>
						{node.model
							? "Uses the selected model."
							: "Uses the session default. If none is set, choose a model here."}
					</p>
				)}
			</div>
		</>
	);
}
function OutputFields({ node, editable, onChange }: Fields<Output>) {
	return (
		<>
			<label className={s.field}>
				Output format
				<select
					value={node.format}
					disabled={!editable}
					data-format=""
					onChange={(e) => {
						const { pointer: _old, ...rest } = node;
						onChange({ ...rest, format: e.currentTarget.value === "json" ? "json" : "text" });
					}}
				>
					<option value="text">Text</option>
					<option value="json">JSON</option>
				</select>
			</label>
			{node.format === "json" && (
				<>
					<label className={s.field}>
						JSON Pointer (optional)
						<input
							type="text"
							placeholder="/actions/0"
							data-pointer=""
							readOnly={!editable}
							value={node.pointer ?? ""}
							maxLength={512}
							onChange={(e) => onChange({ ...node, pointer: e.currentTarget.value })}
						/>
					</label>
					<p>
						Leave blank for the whole JSON value. Invalid JSON, Markdown fences and missing fields fail at this
						output.
					</p>
				</>
			)}
		</>
	);
}
export function Done({ onDone }: { onDone: () => void }) {
	return (
		<button className={s.primary} type="button" onClick={onDone} data-done="">
			<CheckIcon /> Done
		</button>
	);
}
