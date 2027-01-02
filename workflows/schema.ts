// These schemas cross all three facets. The graph has no dependency on the canvas library.
import { arr, int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";

export const MAX_NODES = 32;
export const MAX_EDGES = 64;
export const MAX_TEXT = 32_768;
export const MAX_GRAPH_BYTES = 128 * 1024;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_ATTACHMENTS = 4;
export const MAX_RESULT = 32_768;
export const MAX_TRACE = 96 * 1024;
export const NodeId = str({ min: 1, max: 48 });
const base = {
	id: NodeId,
	label: str({ min: 1, max: 80 }),
	position: opt(obj({ x: int({ min: -50000, max: 50000 }), y: int({ min: -50000, max: 50000 }) })),
};
export const Mode = oneOf("manual", "chat", "schedule", "webhook");
export type Mode = Static<typeof Mode>;
export const Trigger = obj({
	...base,
	kind: lit("trigger"),
	mode: Mode,
	everyMinutes: opt(int({ min: 1, max: 43200 })),
});
export type Trigger = Static<typeof Trigger>;
export const Input = obj({
	...base,
	kind: lit("input"),
	type: oneOf("text", "file", "image"),
	text: opt(str({ max: MAX_TEXT })),
});
export type Input = Static<typeof Input>;
export const Agent = obj({
	...base,
	kind: lit("agent"),
	prompt: str({ max: 12000 }),
	system: opt(str({ max: 8000 })),
	model: opt(ModelChoice),
});
export type Agent = Static<typeof Agent>;
export const Output = obj({
	...base,
	kind: lit("output"),
	format: oneOf("text", "json"),
	pointer: opt(str({ max: 512 })),
});
export type Output = Static<typeof Output>;
export const Step = union([Trigger, Input, Agent, Output]);
export type Step = Static<typeof Step>;
export const Edge = obj({ from: NodeId, to: NodeId });
export type Edge = Static<typeof Edge>;
export const Graph = obj({
	version: lit(1),
	nodes: arr(Step, { min: 1, max: MAX_NODES }),
	edges: arr(Edge, { max: MAX_EDGES }),
});
export type Graph = Static<typeof Graph>;

export const ImageMime = oneOf("image/png", "image/jpeg", "image/webp");
export const Image = obj({ mimeType: ImageMime, data: str({ min: 1, max: Math.ceil(MAX_IMAGE_BYTES / 3) * 4 }) });
export type Image = Static<typeof Image>;
export const Binding = union([
	obj({ id: NodeId, type: lit("text"), text: str({ max: MAX_TEXT }) }),
	obj({ id: NodeId, type: lit("file"), name: str({ min: 1, max: 200 }), text: str({ max: MAX_TEXT }) }),
	obj({ id: NodeId, type: lit("image"), image: Image }),
]);
export type Binding = Static<typeof Binding>;
export const Bindings = arr(Binding, { max: MAX_NODES });
export const Invocation = obj({
	node: Agent,
	text: str({ min: 1, max: 131072 }),
	images: arr(Image, { max: MAX_ATTACHMENTS }),
});
export type Invocation = Static<typeof Invocation>;
