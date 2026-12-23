import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	AddIcon,
	CheckIcon,
	CloseSmallIcon,
	CompressIcon,
	ErrorIcon,
	HistoryIcon,
	MoreHorizIcon,
} from "@earendil-works/pi-roam/v1/web";
import {
	Background,
	type Edge as FlowEdge,
	Handle,
	type Node,
	type NodeProps,
	type OnConnect,
	type OnEdgesChange,
	type OnNodeDrag,
	type OnNodesChange,
	Panel,
	Position,
	ReactFlow,
	ReactFlowProvider,
	useReactFlow,
	useReactFlowStoreApi,
} from "@xyflow/react";
import "@xyflow/react/base.css";
import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import styles from "./canvas.module.css";
import { agentSummary } from "./commands.ts";
import { sourcesOf } from "./graph.ts";
import { StepIcon } from "./icons.tsx";
import { layoutGraph, type Point, STEP_HEIGHT, STEP_WIDTH } from "./layout.ts";
import type { Edge, Graph, Step } from "./schema.ts";
import { type Live, SessionToggle } from "./session.tsx";

type Move = Point & { id: string };
type Measurement = { kind: Step["kind"]; width: number; height: number };

type CanvasProps = {
	graph: Graph;
	selected: string | null;
	editable: boolean;
	onSelect: (id: string | null) => void;
	onInsert: (after: string) => void;
	onConnect: (edge: Edge) => void;
	onMove: (positions: Move[]) => void;
	onDisconnect: (edge: Edge) => void;
	states: ReadonlyMap<string, string>;
	live: Live;
};

type WorkflowNode = Node<
	{
		step: Step;
		summary: string;
		status: string | undefined;
		watch: { open: boolean; toggle: () => void } | undefined;
		insert: ((after: string) => void) | undefined;
	},
	"workflow"
>;

const FIT = { padding: "20px", maxZoom: 1 } as const;
const MIN_ZOOM = 0.03;
const MAX_ZOOM = 1.6;
const EDIT_KEYS = {
	"node.a11yDescription.default":
		"Press Enter or Space to select this step, then use the arrow keys to move it. Press Escape to clear the selection.",
	"edge.a11yDescription.default":
		"Press Enter or Space to select this connection. Press Delete to disconnect it or Escape to clear the selection.",
};
const READ_KEYS = {
	"node.a11yDescription.default": "Press Enter or Space to inspect this step. Press Escape to clear the selection.",
};
const BOUNDS = [
	[-50_000, -50_000],
	[50_000 + STEP_WIDTH, 50_000 + STEP_HEIGHT],
] satisfies [[number, number], [number, number]];

function preview(graph: Graph, step: Step): string {
	switch (step.kind) {
		case "trigger":
			switch (step.mode) {
				case "manual":
					return "Starts manually";
				case "chat":
					return "Starts from chat";
				case "schedule":
					return step.everyMinutes === undefined ? "Scheduled" : `Every ${step.everyMinutes} min`;
				case "webhook":
					return "Starts from a webhook";
			}
			break;
		case "input":
			return step.type === "text"
				? excerpt(step.text) || "Text input"
				: step.type === "file"
					? "File attachment"
					: "Image attachment";
		case "agent":
			return excerpt(agentSummary(step, sourcesOf(graph, step.id)));
		case "output":
			return `${step.format === "json" ? "JSON" : "Plain text"}${step.pointer ? ` · ${excerpt(step.pointer)}` : ""}`;
	}
}

function excerpt(text: string | undefined): string {
	const value = text?.trim().replace(/\s+/g, " ") ?? "";
	return value.length > 180 ? `${value.slice(0, 179)}…` : value;
}

const statusIcons = {
	running: { Icon: HistoryIcon, label: "Running" },
	succeeded: { Icon: CheckIcon, label: "Succeeded" },
	failed: { Icon: ErrorIcon, label: "Failed" },
	skipped: { Icon: MoreHorizIcon, label: "Skipped" },
};

function statusFor(value: string | undefined) {
	switch (value) {
		case "running":
		case "succeeded":
		case "failed":
		case "skipped":
			return statusIcons[value];
		default:
			return undefined;
	}
}

function Port({ label, side, enabled }: { label: string; side: "in" | "out"; enabled: boolean }) {
	const outgoing = side === "out";
	return (
		// Keep port activation from selecting the card; React Flow handles the port's own click/drag first.
		// biome-ignore lint/a11y/noStaticElementInteractions: This wrapper only prevents the graph's parent click handler.
		// biome-ignore lint/a11y/useKeyWithClickEvents: The Handle below is the focusable control and handles its own keyboard activation.
		<div onClick={(event) => event.stopPropagation()}>
			<Handle
				aria-hidden={!enabled || undefined}
				aria-label={enabled ? label : undefined}
				className={`${styles.port} nokey`}
				id={side}
				isConnectable={enabled}
				isConnectableStart={enabled && outgoing}
				isConnectableEnd={enabled && !outgoing}
				position={outgoing ? Position.Right : Position.Left}
				role={enabled ? "button" : undefined}
				tabIndex={enabled ? 0 : undefined}
				title={enabled ? label : undefined}
				type={outgoing ? "source" : "target"}
				onKeyDown={enabled ? activatePort : undefined}
			/>
		</div>
	);
}

function activatePort(event: KeyboardEvent<HTMLDivElement>): void {
	if ((event.key !== "Enter" && event.key !== " ") || event.altKey || event.ctrlKey || event.metaKey) return;
	event.preventDefault();
	if (event.repeat) return;
	const el = event.currentTarget;
	const rect = el.getBoundingClientRect();
	el.dispatchEvent(
		new MouseEvent("click", {
			bubbles: true,
			cancelable: true,
			clientX: rect.left + rect.width / 2,
			clientY: rect.top + rect.height / 2,
		}),
	);
}

function WorkflowCard({
	data: { step, status, watch, insert, summary },
	isConnectable,
	selected,
}: NodeProps<WorkflowNode>) {
	const outcome = statusFor(status);
	return (
		<div
			className={styles.card}
			data-kind={step.kind}
			data-selected={selected || undefined}
			data-workflow-node={step.id}
		>
			{step.kind !== "trigger" && <Port label={`Connect to ${step.label}`} side="in" enabled={isConnectable} />}
			{step.kind !== "output" && <Port label={`Connect from ${step.label}`} side="out" enabled={isConnectable} />}
			<div className={styles.heading}>
				<span className={styles.tile} aria-hidden="true">
					<StepIcon kind={step.kind} />
				</span>
				<div className={styles.nameBlock}>
					{step.label.trim().toLowerCase() !== step.kind && <div className={styles.kind}>{step.kind}</div>}
					<div className={styles.name} title={step.label}>
						{step.label}
					</div>
				</div>
				{outcome !== undefined && (
					<span
						aria-label={outcome.label}
						className={styles.status}
						data-status={status}
						role="img"
						title={outcome.label}
					>
						<outcome.Icon />
					</span>
				)}
			</div>
			<div className={styles.foot}>
				{watch ? (
					<SessionToggle
						className="nodrag nopan nokey"
						step={step.id}
						label={step.label}
						running={status === "running"}
						open={watch.open}
						onToggle={watch.toggle}
					/>
				) : (
					<div className={styles.preview} title={summary}>
						{summary}
					</div>
				)}
				{insert !== undefined && step.kind !== "output" && (
					<IconButton
						aria-label={`Add step after ${step.label}`}
						className={`${styles.insert} nodrag nopan nokey`}
						onClick={(event) => {
							event.stopPropagation();
							insert(step.id);
						}}
						title={`Add step after ${step.label}`}
					>
						<AddIcon />
					</IconButton>
				)}
			</div>
		</div>
	);
}

const nodeTypes = { workflow: WorkflowCard };

/** Avoid passing arbitrary imported ids into React Flow's internal attribute selectors. */
function flowId(id: string): string {
	return /^[a-zA-Z0-9_-]+$/.test(id) ? id : `~${Array.from(id, (c) => c.codePointAt(0)?.toString(16)).join(".")}`;
}

function ViewControls() {
	const { fitView, zoomIn, zoomOut } = useReactFlow();
	return (
		<Panel position="bottom-right" className={styles.tools} aria-label="Graph view" role="group">
			<IconButton aria-label="Zoom out" title="Zoom out" onClick={() => void zoomOut()}>
				<span className={styles.minus} aria-hidden="true" />
			</IconButton>
			<IconButton aria-label="Zoom in" title="Zoom in" onClick={() => void zoomIn()}>
				<AddIcon />
			</IconButton>
			<IconButton aria-label="Fit graph" title="Fit graph" onClick={() => void fitView(FIT)}>
				<CompressIcon />
			</IconButton>
		</Panel>
	);
}

/** Handles plain Escape only when a tap-to-connect interaction is pending. */
function useCancelLink() {
	const { connectionStore, optionsStore } = useReactFlowStoreApi();
	return (event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (connectionStore.getState().connectionClickStartHandle === null) return;
		event.preventDefault();
		event.stopPropagation();
		optionsStore.getState().updateConnectionClickStart(null);
	};
}

/** Opening an inspector or inserting a step must not leave the output outside the pane.
 * Observe only the available space and topology, never the pan/zoom transform. */
function Frame({ container }: { container: React.RefObject<HTMLDivElement | null> }) {
	const { fitView } = useReactFlow();
	useEffect(() => {
		const element = container.current;
		if (!element) return;
		let frame = 0;
		const measure = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				if (element.clientWidth && element.clientHeight) void fitView(FIT);
			});
		});
		measure.observe(element);
		return () => {
			measure.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [container, fitView]);
	return null;
}

export function Canvas(props: CanvasProps) {
	const container = useRef<HTMLDivElement>(null);
	const topology = `${props.graph.nodes.map((n) => n.id).join(",")}/${props.graph.edges.map((e) => `${e.from}:${e.to}`).join(",")}`;
	return (
		<div className={styles.canvas} ref={container}>
			<ReactFlowProvider fitView initialFitViewOptions={FIT} initialMinZoom={MIN_ZOOM} initialMaxZoom={MAX_ZOOM}>
				<Frame key={topology} container={container} />
				<CanvasFlow {...props} />
			</ReactFlowProvider>
		</div>
	);
}

function CanvasFlow({
	graph,
	selected,
	editable,
	onSelect,
	onInsert,
	onConnect,
	onMove,
	onDisconnect,
	states,
	live,
}: CanvasProps) {
	const id = useId();
	const cancelLink = useCancelLink();
	const positions = useMemo(() => layoutGraph(graph), [graph]);
	const stepByFlowId = useMemo(() => new Map(graph.nodes.map((step) => [flowId(step.id), step])), [graph.nodes]);
	const [dragPositions, setDragPositions] = useState<ReadonlyMap<string, Point>>(() => new Map());
	const [measurements, setMeasurements] = useState<ReadonlyMap<string, Measurement>>(() => new Map());
	const dragging = useRef(new Set<string>());
	const [edgeSelection, setEdgeSelection] = useState<string | null>(null);
	const links = useMemo(() => {
		const result = new Map<string, { edge: Edge; visual: FlowEdge }>();
		for (const edge of graph.edges) {
			const source = flowId(edge.from);
			const target = flowId(edge.to);
			const from = stepByFlowId.get(source);
			const to = stepByFlowId.get(target);
			if (from === undefined || to === undefined || from.kind === "output" || to.kind === "trigger" || from === to)
				continue;
			const id = `edge-${source.length}-${source}-${target}`;
			result.set(id, {
				edge,
				visual: {
					id,
					source,
					target,
					sourceHandle: "out",
					targetHandle: "in",
					type: "smoothstep",
					ariaLabel: `Connection from ${from.label} to ${to.label}`,
					interactionWidth: 24,
				},
			});
		}
		return result;
	}, [graph.edges, stepByFlowId]);
	const selectedEdge = selected === null && edgeSelection !== null ? links.get(edgeSelection)?.edge : undefined;
	const nodes = useMemo(
		() =>
			Array.from(
				stepByFlowId,
				([key, step]): WorkflowNode => ({
					id: key,
					type: "workflow",
					position: (editable ? dragPositions.get(key) : undefined) ?? positions.get(step.id) ?? { x: 0, y: 0 },
					width: STEP_WIDTH,
					height: STEP_HEIGHT,
					// Preserve React Flow's measured handle bounds when a controlled node moves or is selected.
					...(measurements.get(key)?.kind === step.kind ? { measured: measurements.get(key) } : {}),
					selected: selected === step.id,
					deletable: false,
					ariaLabel: step.label.trim().toLowerCase() === step.kind ? step.label : `${step.label}, ${step.kind}`,
					data: {
						step,
						summary: preview(graph, step),
						status: states.get(step.id),
						watch: live.sessions.has(step.id)
							? { open: live.watching === step.id, toggle: () => live.onWatch(step.id) }
							: undefined,
						insert: editable ? onInsert : undefined,
					},
				}),
			),
		[graph, stepByFlowId, dragPositions, measurements, positions, selected, states, live, editable, onInsert],
	);
	const edges = useMemo(
		() =>
			Array.from(links.values(), ({ edge, visual }) => ({
				...visual,
				selected: editable && selectedEdge === edge,
				selectable: editable,
				deletable: false,
			})),
		[links, editable, selectedEdge],
	);

	const commitMove = useCallback(
		(moves: readonly { id: string; position: Point }[]) => {
			if (!editable) return;
			const changed: Move[] = [];
			for (const move of moves) {
				const step = stepByFlowId.get(move.id);
				if (step === undefined) continue;
				const { x, y } = move.position;
				if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
				const next = {
					id: step.id,
					x: Math.max(-50_000, Math.min(50_000, Math.round(x))),
					y: Math.max(-50_000, Math.min(50_000, Math.round(y))),
				};
				const previous = positions.get(step.id);
				if (previous?.x !== next.x || previous.y !== next.y) changed.push(next);
			}
			if (changed.length > 0) onMove(changed);
		},
		[editable, stepByFlowId, positions, onMove],
	);

	const onNodesChange = useCallback<OnNodesChange<WorkflowNode>>(
		(changes) => {
			let selection: string | null | undefined;
			const transient: { id: string; position?: Point }[] = [];
			const nudges: { id: string; position: Point }[] = [];
			const resized: ({ id: string } & Measurement)[] = [];
			for (const change of changes) {
				if (change.type === "dimensions" && change.dimensions !== undefined) {
					const step = stepByFlowId.get(change.id);
					if (step !== undefined) resized.push({ id: change.id, kind: step.kind, ...change.dimensions });
				} else if (change.type === "select") {
					const step = stepByFlowId.get(change.id);
					if (step === undefined) continue;
					if (change.selected) selection = step.id;
					else if (selection === undefined && step.id === selected) selection = null;
				} else if (change.type === "position" && change.position !== undefined) {
					if (change.dragging && editable) {
						dragging.current.add(change.id);
						transient.push({ id: change.id, position: change.position });
					} else if (dragging.current.delete(change.id)) {
						// Drop the transient position. Only the drag-stop handler commits a completed drag.
						transient.push({ id: change.id });
					} else if (editable) {
						nudges.push({ id: change.id, position: change.position });
					}
				}
			}
			if (selection !== undefined && selection !== selected) {
				if (selection !== null) setEdgeSelection(null);
				onSelect(selection);
			}
			if (transient.length > 0)
				setDragPositions((current) => {
					const moving = new Map(current);
					for (const { id, position } of transient) {
						if (position === undefined) moving.delete(id);
						else moving.set(id, position);
					}
					return moving;
				});
			if (resized.length > 0)
				setMeasurements((current) => {
					const measured = new Map(current);
					for (const { id, ...dimensions } of resized) measured.set(id, dimensions);
					return measured;
				});
			if (nudges.length > 0) commitMove(nudges);
		},
		[commitMove, editable, onSelect, selected, stepByFlowId],
	);
	const onNodeDragStop = useCallback<OnNodeDrag<WorkflowNode>>(
		(event, _, moved) => {
			if (event.type !== "touchcancel" && event.type !== "pointercancel") commitMove(moved);
		},
		[commitMove],
	);
	const onEdgesChange = useCallback<OnEdgesChange>(
		(changes) => {
			if (!editable) return;
			setEdgeSelection((current) => {
				let next = current;
				for (const change of changes) {
					if (change.type !== "select") continue;
					if (change.selected) next = change.id;
					else if (next === change.id) next = null;
				}
				return next;
			});
		},
		[editable],
	);
	const connect = useCallback<OnConnect>(
		({ source, target }) => {
			const from = stepByFlowId.get(source);
			const to = stepByFlowId.get(target);
			if (editable && from !== undefined && to !== undefined) onConnect({ from: from.id, to: to.id });
		},
		[editable, onConnect, stepByFlowId],
	);
	const disconnect = () => {
		if (!editable || selectedEdge === undefined) return;
		setEdgeSelection(null);
		onDisconnect(selectedEdge);
	};

	return (
		<ReactFlow
			aria-label="Workflow graph"
			ariaLabelConfig={editable ? EDIT_KEYS : READ_KEYS}
			className={styles.flow}
			connectOnClick={editable}
			connectionDragThreshold={5}
			connectionRadius={22}
			deleteKeyCode={null}
			edges={edges}
			edgesFocusable={editable}
			edgesReconnectable={false}
			fitView
			fitViewOptions={FIT}
			id={id}
			maxZoom={MAX_ZOOM}
			minZoom={MIN_ZOOM}
			multiSelectionKeyCode={null}
			nodeDragThreshold={4}
			nodeExtent={BOUNDS}
			nodes={nodes}
			nodesConnectable={editable}
			nodesDraggable={editable}
			nodeTypes={nodeTypes}
			onConnect={connect}
			onEdgesChange={onEdgesChange}
			onKeyDownCapture={cancelLink}
			onKeyDown={(event) => {
				if (event.defaultPrevented || (event.key !== "Delete" && event.key !== "Backspace")) return;
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				if (
					!editable ||
					selectedEdge === undefined ||
					!(event.target instanceof Element) ||
					!event.target.closest(".react-flow__edge.selected")
				)
					return;
				event.preventDefault();
				disconnect();
			}}
			onNodeDragStop={onNodeDragStop}
			onNodesChange={onNodesChange}
			panActivationKeyCode={null}
			panOnDrag
			panOnScroll
			selectionKeyCode={null}
			selectNodesOnDrag={false}
			zoomActivationKeyCode={null}
			zoomOnDoubleClick={false}
			zoomOnPinch
			zoomOnScroll={false}
		>
			<Background gap={22} size={1.2} />
			<ViewControls />
			{editable && selectedEdge !== undefined && (
				<Panel position="bottom-left" className={styles.tools}>
					<Button hierarchy="tertiary" onClick={disconnect}>
						<CloseSmallIcon /> Disconnect
					</Button>
				</Panel>
			)}
		</ReactFlow>
	);
}
