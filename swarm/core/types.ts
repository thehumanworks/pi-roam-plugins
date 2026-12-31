import type * as Durable from "@earendil-works/pi-durable";

export type Context = Parameters<Durable.Harness["root"]>[0];
export type Limits = { parallel?: number; workers?: number; turns?: number };
export type Assignment = { name: string; task: string; after?: string[] };
export type Plan = { goal: string; context?: string; shared?: boolean; workers: Assignment[] };
export type Start = Plan & { wait?: boolean };
export type Note = { author: string; text: string };
export type Receipt = {
	name: string;
	status: "queued" | "running" | "succeeded" | "failed" | "blocked" | "cancelled";
	answer?: string;
	error?: string;
	conversation?: Durable.ConversationId;
};
export type Report = {
	id: string;
	goal: string;
	status: "running" | "succeeded" | "failed" | "cancelled";
	workers: Receipt[];
	notes: Note[];
};
export type Host = {
	input?: (parent: Durable.ConversationId, text: string) => Durable.InputSubmissionDraft;
	prepare?: (
		args: {
			conversation: Durable.ConversationId;
			name: string;
			runId: string;
			shared: boolean;
			policy?: Durable.JsonObject;
		},
		ctx: Context,
	) => Promise<void>;
};
export type Engine = {
	extension: Durable.Extension;
	start(
		h: Durable.Harness,
		parent: Durable.ConversationId,
		key: string,
		plan: Start,
		ctx: Context,
		policy?: Durable.JsonObject,
	): Promise<Report>;
	status(h: Durable.Harness, id: string | undefined, ctx: Context): Promise<Report[]>;
	wait(h: Durable.Harness, id: string, ctx: Context): Promise<Report>;
	cancel(h: Durable.Harness, id: string, ctx: Context): Promise<Report>;
	limits(h: Durable.Harness, ctx: Context, set?: Limits): Promise<Limits>;
	board(
		h: Durable.Harness,
		conversation: Durable.ConversationId,
		ctx: Context,
		post?: { key: string; text: string },
	): Promise<Note[]>;
};
