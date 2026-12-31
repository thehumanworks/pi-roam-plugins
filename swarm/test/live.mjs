// Explicit live check. Pi owns the login. Use synthetic evidence and report only protocol observations.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const extension = process.env.PI_SWARM_ENTRY
	? resolve(process.env.PI_SWARM_ENTRY)
	: fileURLToPath(new URL("../index.ts", import.meta.url));
const cli = process.env.PI_TEST_CLI || "pi";
const model = process.env.PI_TEST_MODEL || "openai/gpt-6-luna";
const work = mkdtempSync(join(tmpdir(), "pi-swarm-live-"));
const values = ["left", "right"].map(() => randomBytes(5).toString("hex"));
try {
	for (const [i, name] of ["left", "right"].entries()) writeFileSync(join(work, `${name}.txt`), values[i]);
	const guard = join(work, "guard.mjs");
	writeFileSync(
		guard,
		`
 import {resolve} from "node:path";
 export default function(pi) {
  let started=false, reads=0;
  pi.on("tool_call", e => {
    if (e.toolName === "swarm_start" && !started && e.input.workers?.length === 2) {
      started=true;
      return;
    }
    if (e.toolName === "read" && e.parentToolCallId && reads++ < 4 &&
      ["left.txt","right.txt"].some(name=>resolve(name)===resolve(e.input.path))) return;
    if (e.toolName === "swarm_wait") return;
    return {block:true,reason:"Outside the two-worker read-only check."};
  });
 }`,
	);
	const prompt =
		"/swarm Run this integration test. Call swarm_start once with wait=false, exactly two independent workers named left and right. Each must use read on its own file (left.txt or right.txt) and return only its file's exact content. Then call swarm_wait with the run id. Reply with only the two values, left then right, separated by a single space. Do not read files yourself.";
	const child = spawnSync(
		cli,
		[
			"--offline",
			"--no-extensions",
			"--no-context-files",
			"--no-skills",
			"--no-mcp",
			"--no-session",
			"--no-prompt-templates",
			"-e",
			guard,
			"-e",
			extension,
			"--tools",
			"read,swarm_start,swarm_wait",
			"--model",
			model,
			"--thinking",
			"low",
			"--system-prompt",
			"Complete this short protocol test. Follow your own assignment exactly.",
			"--mode",
			"json",
			"-p",
			prompt,
		],
		{ cwd: work, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
	);
	const events =
		child.stdout
			?.split("\n")
			.filter((line) => line.startsWith("{"))
			.map((line) => JSON.parse(line)) ?? [];
	const calls = events.filter((e) => e.type === "tool_execution_end");
	const start = calls.find((e) => e.toolName === "swarm_start" && !e.isError)?.result?.details;
	const run = calls.find((e) => e.toolName === "swarm_wait" && !e.isError)?.result?.details;
	const final = events.filter((e) => e.type === "message_end" && e.message?.role === "assistant").at(-1)?.message;
	const text = final?.content
		.filter((p) => p.type === "text")
		.map((p) => p.text)
		.join("")
		.trim();
	const observed = {
		model,
		exit: child.status,
		error: child.error?.code,
		reason: final?.stopReason,
		tools: calls.map((e) => [e.toolName, !e.isError]),
		started: start?.status,
		joined: run?.status,
		workers: run?.workers?.map((w) => [w.status, w.error?.match(/^[a-z_]+$/)?.[0]]),
		verified: text === values.join(" "),
	};
	console.log(observed);
	if (
		child.status !== 0 ||
		!run?.id ||
		start?.id !== run.id ||
		run.status !== "succeeded" ||
		!values.every((value, i) => run.workers.find((w) => w.name === ["left", "right"][i])?.answer.trim() === value) ||
		!observed.verified
	) {
		throw new Error("Live Pi swarm protocol failed. Verify model access and tool events.");
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}
