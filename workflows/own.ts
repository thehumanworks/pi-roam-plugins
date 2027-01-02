// Private wire contract: only the server can ask the worker to run a workflow step.
import { lit, method, nullable, obj, oneOf, Session, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { workflowsPlugin } from "./plugin.ts";
import { Invocation, MAX_RESULT } from "./schema.ts";

export const agentProblems = {
	closed: "Pi could not open this session. Make sure it is still active and try again.",
	noModel: "Choose a model for this step or configure a default model for its session.",
	modelUnavailable:
		"The chosen model is not available to this session. Check the provider sign-in and model access, or choose another model.",
	imageUnsupported:
		"This model does not accept images. Choose an image-capable chat model or remove the image inputs.",
	invalidImage: "An image is invalid. Upload a PNG, JPEG, or WebP image within the attachment size limit.",
	isolation:
		"Pi could not verify that the workflow step has its own conversation. No prompt was sent; try again in a fresh session.",
	stopped: "The workflow agent was stopped or timed out. Start a new run to try again.",
	noAnswer: "The agent returned no final text. Ask the step for a text answer or choose another model.",
	tooLong: "The agent response is too long. Ask the step for a shorter answer.",
	failed: "Pi could not finish the agent step. Check the session and model provider, then try again.",
} as const;

export type AgentProblem = keyof typeof agentProblems;

const AgentReply = union([
	obj({ kind: lit("answered"), text: str({ min: 1, max: MAX_RESULT }) }),
	obj({
		kind: lit("failed"),
		problem: oneOf(
			"closed",
			"noModel",
			"modelUnavailable",
			"imageUnsupported",
			"invalidImage",
			"isolation",
			"stopped",
			"noAnswer",
			"tooLong",
			"failed",
		),
	}),
]);

const Attempt = str({ min: 1, max: 64 });

/** `run` answers once, at the end. `opened` answers as soon as the same attempt's Durable conversation is
 * committed, so a page can follow it from there, or null if the attempt ends without one. */
export const WorkflowAgent = workflowsPlugin.remote("agent", {
	version: 2,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		run: method(obj({ attempt: Attempt, input: Invocation }), AgentReply),
		opened: method(obj({ attempt: Attempt }), nullable(ConversationKey)),
	},
});
