import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArrowBackIcon,
	CheckIcon,
	CloseSmallIcon,
	HistoryIcon,
	StopCircleIcon,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useRef, useState } from "react";
import {
	type Binding,
	type Graph,
	MAX_IMAGE_BYTES,
	MAX_TEXT,
	type Run,
	type StepReport,
	type StepSession,
	type Image as WorkflowImage,
} from "./contract.ts";
import { needsEventPrompt, trigger } from "./graph.ts";
import { StepIcon } from "./icons.tsx";
import { SessionStream, SessionToggle, useFocusAfter } from "./session.tsx";
import s from "./workflows.module.css";

async function bindingFor(id: string, type: "image" | "file", file: File): Promise<Binding> {
	if (type === "file") {
		if (file.size > MAX_TEXT) throw new Error("Select a UTF-8 text file up to 32 KiB.");
		try {
			const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
			if (text.includes("\0")) throw new Error();
			return { id, type, name: file.name.slice(0, 200), text };
		} catch {
			throw new Error("This is not a UTF-8 text file.");
		}
	}
	if (file.size > MAX_IMAGE_BYTES || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
		throw new Error("Choose a PNG, JPEG or WebP image up to 1 MiB.");
	const data = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
		reader.onerror = () => reject(new Error("This image cannot be read."));
		reader.readAsDataURL(file);
	});
	return { id, type: "image", image: { mimeType: file.type as WorkflowImage["mimeType"], data } };
}

const INFO = ["info"] as const;
export function RunForm({
	workspace,
	graph,
	revision,
	onRun,
	pending,
}: {
	workspace: WorkspaceId;
	graph: Graph;
	revision: number;
	onRun: (args: {
		revision: number;
		inputs: Binding[];
		event: string;
		requestId: string;
	}) => Promise<string | undefined>;
	pending: boolean;
}) {
	const [error, setError] = useState("");
	const [reading, setReading] = useState(false);
	const prefix = useId();
	const start = trigger(graph);
	const eventInput = graph.edges.some(
		(e) => e.from === start?.id && graph.nodes.some((n) => n.id === e.to && n.kind !== "input"),
	);
	const eventRequired = needsEventPrompt(graph);
	const fields = graph.nodes.filter((n) => n.kind === "input");
	const hasAgent = graph.nodes.some((n) => n.kind === "agent");
	const place = useWorkspace(workspace, INFO);
	const inSession = place.kind === "ready" && place.held.data.info.kind === SessionWorkspace.name;
	const run = async (form: FormData) => {
		if (reading || pending) return;
		setError("");
		setReading(true);
		try {
			const inputs: Binding[] = [];
			for (const node of fields) {
				const value = form.get(`node:${node.id}`);
				if (node.type === "text") {
					if (typeof value !== "string" || !value.trim()) throw new Error(`Enter a value for ${node.label}.`);
					inputs.push({ id: node.id, type: "text", text: value });
				} else if (value instanceof File && value.name) inputs.push(await bindingFor(node.id, node.type, value));
				else throw new Error(`Choose a file for ${node.label}.`);
			}
			const message = await onRun({
				revision,
				inputs,
				event: String(form.get("event") ?? ""),
				requestId: crypto.randomUUID(),
			});
			if (message) setError(message);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Cannot read this input.");
		} finally {
			setReading(false);
		}
	};
	return (
		<form
			className={s.form}
			onSubmit={(e) => {
				e.preventDefault();
				void run(new FormData(e.currentTarget));
			}}
		>
			<div className={s.stack}>
				<strong>
					Revision {revision} · {graph.nodes.length} steps
				</strong>
				<p>Values here apply only to this run. Output is kept in your run history.</p>
			</div>
			{eventInput && (
				<label className={s.field}>
					{eventRequired ? "Event text (agent prompt)" : "Event text"}
					<textarea
						rows={3}
						name="event"
						data-event-input=""
						maxLength={MAX_TEXT}
						required={eventRequired}
						placeholder={eventRequired ? "Enter the prompt for this run" : "Optional message or payload"}
					/>
				</label>
			)}
			{fields.map((node) => (
				<label className={s.field} key={node.id} htmlFor={prefix + node.id}>
					{node.label}
					{node.type === "text" ? (
						<textarea
							name={`node:${node.id}`}
							required
							rows={4}
							id={prefix + node.id}
							data-run-input={node.id}
							maxLength={MAX_TEXT}
							defaultValue={node.text ?? ""}
						/>
					) : (
						<>
							<input
								type="file"
								id={prefix + node.id}
								data-run-input={node.id}
								name={`node:${node.id}`}
								required
								accept={node.type === "image" ? "image/png,image/jpeg,image/webp" : undefined}
							/>
							<span className={s.hint}>
								{node.type === "image" ? "PNG, JPEG or WebP · up to 1 MiB" : "UTF-8 text · up to 32 KiB"}
							</span>
						</>
					)}
				</label>
			))}
			{hasAgent && (
				<div className={s.notice}>
					{inSession
						? "You need Send permission in this session."
						: "This run creates a private Pi session. You need permission to create sessions here."}{" "}
					Connected inputs go to the selected model. People with access to its transcript may see those inputs.
				</div>
			)}
			{error && (
				<div className={s.error} role="alert">
					{error}
				</div>
			)}
			<button type="submit" className={s.primary} data-launch="" disabled={reading || pending}>
				{reading || pending ? "Starting…" : "Run workflow"}
			</button>
		</form>
	);
}

function duration(ms: number) {
	return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
function present(step: StepReport) {
	const result = step.result ?? "";
	if (step.format !== "json") return result;
	try {
		const value: unknown = JSON.parse(result);
		// Avoid unbounded whitespace growth in a deeply nested value.
		if (result.length < 4000) return JSON.stringify(value, null, 2);
	} catch {
		return result;
	}
	return result;
}
const status = {
	running: "Running",
	failed: "Failed",
	succeeded: "Succeeded",
	interrupted: "Interrupted",
	cancelled: "Cancelled",
	pending: "Pending",
	skipped: "Skipped",
};
export function Copy({ value, label = "Copy" }: { value: string; label?: string }) {
	return <CopyAction key={value} value={value} label={label} />;
}
function CopyAction({ value, label }: { value: string; label: string }) {
	const [message, setMessage] = useState("");
	return (
		<button
			type="button"
			className={s.quiet}
			onClick={async () => {
				try {
					await navigator.clipboard.writeText(value);
					setMessage("Copied");
				} catch {
					setMessage("Select the text to copy");
				}
			}}
		>
			{message || label}
		</button>
	);
}
export function RunHistory({
	runs,
	sessions,
	selected,
	watching,
	onWatch,
	onChoose,
	onClose,
	onCancel,
	pending,
}: {
	runs: Run[];
	sessions: readonly StepSession[];
	selected: string | null;
	/** The step whose session is open in place of the run's summary. */
	watching: string | undefined;
	onWatch: (run: string, step: string | undefined) => void;
	onChoose: (id: string) => void;
	onClose?: () => void;
	onCancel?: (run: string) => void;
	pending: boolean;
}) {
	const run = runs.find((r) => r.run === selected) ?? runs[0];
	const linked = new Map(sessions.filter((link) => link.run === run?.run).map((link) => [link.step, link]));
	const link = watching === undefined ? undefined : linked.get(watching);
	const step = link && run?.steps.find((step) => step.id === link.step);
	const root = useRef<HTMLDivElement>(null);
	const left = useRef<string>(undefined);
	const open = step ? step.id : undefined;
	useFocusAfter(open && "session", root, () => {
		const toggles = [...(root.current?.querySelectorAll("[data-session-toggle]") ?? [])];
		return open === undefined
			? toggles.find((toggle) => toggle.getAttribute("data-session-toggle") === left.current)
			: root.current?.querySelector("[data-session-close]");
	});
	const watch = (id: string, step: string | undefined) => {
		left.current = step ?? left.current;
		onWatch(id, step);
	};
	const stop = run?.state === "running" && onCancel && (
		<button className={s.danger} type="button" disabled={pending} onClick={() => onCancel(run.run)} data-cancel="">
			<StopCircleIcon /> Stop run
		</button>
	);
	if (run && link && step) {
		const agents = run.steps.filter((step) => linked.has(step.id));
		return (
			<div className={s.panel} data-runs="" data-watching={step.id} ref={root}>
				<div className={s.panelTitle}>
					<button
						type="button"
						className={s.iconButton}
						onClick={() => watch(run.run, undefined)}
						aria-label="Hide session"
						title="Hide session"
						data-session-close=""
					>
						<ArrowBackIcon />
					</button>
					<div className={s.grow}>
						{agents.length > 1 ? (
							<select
								className={s.select}
								aria-label="Agent session"
								value={step.id}
								onChange={(e) => watch(run.run, e.currentTarget.value)}
							>
								{agents.map((agent) => (
									<option key={agent.id} value={agent.id}>
										{agent.label} · {status[agent.state]}
									</option>
								))}
							</select>
						) : (
							<h2>{step.label}</h2>
						)}
					</div>
					<output className={s.pill} data-tone={step.state}>
						{status[step.state]}
					</output>
					{stop}
				</div>
				{step.error && (
					<div role="alert" className={s.error}>
						{step.error}
					</div>
				)}
				<SessionStream
					key={`${link.session}/${link.conversation}`}
					session={link.session}
					conversation={link.conversation}
				/>
			</div>
		);
	}
	return (
		<div className={s.panel} data-runs="" ref={root}>
			{onClose && (
				<div className={s.panelTitle}>
					<h2>Your runs</h2>
					<button type="button" className={s.iconButton} onClick={onClose} aria-label="Close history">
						<CloseSmallIcon />
					</button>
				</div>
			)}
			<div className={s.form}>
				{run ? (
					<div className={s.stack} key={run.run} data-outcome={run.state}>
						<select
							className={s.select}
							aria-label="Select run"
							onChange={(e) => onChoose(e.currentTarget.value)}
							value={run.run}
						>
							{runs.map((r) => (
								<option key={r.run} value={r.run}>
									{new Date(r.startedAt).toLocaleString()} · {status[r.state]}
								</option>
							))}
						</select>
						<div className={s.row}>
							<output className={s.pill} data-tone={run.state}>
								{status[run.state]}
							</output>
							<span className={s.hint}>
								Rev {run.revision} · {run.source}{" "}
								{run.finishedAt ? `· ${duration(Math.max(0, run.finishedAt - run.startedAt))}` : ""}
							</span>
						</div>
						{stop}
						{run.error && (
							<div role="alert" className={s.error}>
								{run.error}
							</div>
						)}
						{run.steps
							.filter((step) => step.result !== undefined)
							.map((step) => (
								<div className={s.result} key={step.id}>
									<div className={s.row}>
										<strong>{step.label}</strong>
										<Copy value={step.result ?? ""} />
									</div>
									<pre className={s.code} data-result={step.id}>
										{present(step)}
									</pre>
								</div>
							))}
						<strong>Steps</strong>
						{run.steps.map((step) => (
							<div key={step.id} className={s.connection}>
								<span className={s.mark} data-kind={step.kind}>
									<StepIcon kind={step.kind} />
								</span>
								<span className={s.grow}>
									<strong>{step.label}</strong>
									<small>
										{status[step.state]}
										{step.finishedAt ? ` · ${duration(Math.max(0, step.finishedAt - step.startedAt))}` : ""}
									</small>
								</span>
								{linked.has(step.id) && (
									<SessionToggle
										step={step.id}
										label={step.label}
										running={step.state === "running"}
										open={false}
										onToggle={() => watch(run.run, step.id)}
									/>
								)}
								{step.state === "succeeded" && <CheckIcon />}
							</div>
						))}
					</div>
				) : (
					<div className={s.empty}>
						<HistoryIcon />
						<strong>No runs yet</strong>
						<p>Run this workflow to see its output and each step’s status.</p>
					</div>
				)}
				<p>Only your recent runs appear here. A chat agent’s runs belong to its session.</p>
			</div>
		</div>
	);
}
