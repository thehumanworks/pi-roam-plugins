// The Roam test provider bridges a synthetic conversation to the signed-in
// model. Expose just swarm_start on the lead's first turn and no other tools.

import { randomBytes } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as say } from "@earendil-works/pi-roam/v1/worker";
import { withRoam } from "./roam-fixture.ts";

const models = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null });
const name = process.env.PI_TEST_MODEL || "openai/gpt-6-luna";
const split = name.indexOf("/");
const model = models.getModel(name.slice(0, split), name.slice(split + 1));
if (!model || !models.hasConfiguredAuth(model.provider)) throw new Error(`Sign into Pi with access to ${name}`);
const marker = `abc${randomBytes(6).toString("hex")}`;
const prompt = `/swarm Run a string handoff test. Call swarm_start once with wait=true. Give two workers the goal "Return only the requested string". Worker source must reply with exactly ${marker}. Worker verify must have after ["source"] and reply with only the source answer in uppercase. Give the marker to source only. Return only the verifier's answer to me.`;
let calls = 0;
let final;
const steps = [];
async function bridge({ messages: transcript }, options) {
	const tools = getCurrentTools(transcript);
	const messages = transcript.filter((m) => m.role !== "system");
	const turn = ++calls;
	const allowed = turn === 1 ? tools.filter((t) => t.name === "swarm_start") : [];
	const step = { turn, tools: allowed.length };
	steps.push(step);
	if (turn === 1 && (allowed?.length !== 1 || !JSON.stringify(messages).includes("Use swarm_start")))
		throw new Error("The slash command or tool was missing");
	if (turn === 3 && !JSON.stringify(messages).includes(marker)) throw new Error("No evidence at handoff");
	const response = await models.completeSimple(
		model,
		{ messages, tools: allowed },
		{
			reasoning: "low",
			signal: AbortSignal.any([AbortSignal.timeout(45000), ...(options?.signal ? [options.signal] : [])]),
		},
	);
	const actions = response.content.filter((p) => p.type === "toolCall");
	step.reason = response.stopReason;
	step.actions = actions.map((a) => a.name);
	if (turn === 1) {
		const args = actions[0]?.arguments;
		if (
			actions.length !== 1 ||
			actions[0].name !== "swarm_start" ||
			args.workers?.length !== 2 ||
			args.wait === false ||
			args.workers[1].after?.[0] !== "source"
		)
			throw new Error("Expected a two-worker plan with a dependency");
		return say(actions, { stopReason: "toolUse" });
	}
	if (response.stopReason !== "stop" || actions.length) throw new Error("Expected a text response");
	const text = response.content
		.filter((p) => p.type === "text")
		.map((p) => p.text)
		.join("")
		.trim();
	if (turn === 4) final = text;
	return say(text);
}
await withRoam(async (h, server) => {
	h.respond([bridge, bridge, bridge, bridge]);
	const { name: author, person } = await owner(server, ctx);
	const open = await h.harness(ctx);
	const id = await open.submit(
		undefined,
		{ text: prompt, requestId: "live", author: { kind: "person", person, name: author } },
		ctx,
	);
	const submission = await open.durable.submission(id, ctx);
	await submission.wait(ctx);
	const last = h.results().at(-1);
	const result = last?.tool === "swarm_start" && !last.isError ? JSON.parse(last.text) : undefined;
	const verified =
		calls === 4 &&
		result?.status === "succeeded" &&
		result.workers[0].answer === marker &&
		result.workers[1].answer === marker.toUpperCase() &&
		final === marker.toUpperCase();
	console.log({ model: name, calls, steps, workers: result?.workers.map((w) => w.status), verified });
	if (!verified) throw new Error("Roam did not complete the live handoff");
}, process.env.PI_SWARM_ROOT);
