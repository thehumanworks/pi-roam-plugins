import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Report } from "../core/types.ts";

const cli =
	process.env.PI_TEST_CLI ??
	fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const extension = fileURLToPath(new URL("../index.ts", import.meta.url));

// Both the lead and worker use Pi's native OpenAI-compatible provider. Stub
// fetch in the empty test home to observe the real tool pipeline offline.
const fixture = `
import { appendFileSync } from "node:fs";
export default function (pi) {
 pi.on("tool_call", e => {
  if (e.toolName === "read" && e.parentToolCallId) return { block: true, reason: "User blocked the nested read" };
 });
 let turn = 0;
 globalThis.fetch = async (url, options) => {
  if (String(url) !== "https://fixture.invalid/v1/chat/completions" || ++turn > 5) throw Error("Unexpected request");
  const { tools, messages } = JSON.parse(options.body);
  appendFileSync("requests.jsonl", JSON.stringify({
   authenticated: new Headers(options.headers).get("authorization") === "Bearer synthetic",
   tools: tools.map(t => t.function.name), last: messages.at(-1).content[0]?.text ?? messages.at(-1).content,
  }) + "\\n");
  const calls = [
   ["swarm_start", {goal:"test",shared:true,workers:[{name:"probe",task:"inspect"}]}],
   ["swarm_board", {text:"evidence"}],
   ["read", {path:"evidence.txt"}],
  ];
  const call = calls[turn - 1];
  const delta = { role: "assistant", ...(call ? {tool_calls:[{index:0,id:"c"+turn,type:"function",
   function:{name:call[0],arguments:JSON.stringify(call[1])}}]} : {content:turn === 4 ? "worker answer" : "done"}) };
  const event = {id:"r"+turn, choices:[{index:0,delta,finish_reason:call ? "tool_calls" : "stop"}]};
  return new Response("data: " + JSON.stringify(event) + "\\n\\ndata: [DONE]\\n\\n", {headers:{"content-type":"text/event-stream"}});
 };
}`;

for (const mode of ["text", "json"])
	test(`Pi -p (${mode}) routes /swarm and honors nested permission checks`, (t) => {
		const dir = mkdtempSync(join(tmpdir(), "pi-swarm-cli-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const stub = join(dir, "fixture.mjs");
		writeFileSync(stub, fixture);
		writeFileSync(
			join(dir, "models.json"),
			JSON.stringify({
				providers: {
					fixture: {
						api: "openai-completions",
						baseUrl: "https://fixture.invalid/v1",
						apiKey: "synthetic",
						models: [{ id: "example", contextWindow: 65536, maxTokens: 4096 }],
					},
				},
			}),
		);
		const js = /\.[cm]?js$/.test(cli);
		const result = spawnSync(
			js ? process.execPath : cli,
			[
				...(js ? [cli] : []),
				"--session",
				join(dir, "test.jsonl"),
				"--no-extensions",
				"--no-context-files",
				"-e",
				stub,
				"-e",
				extension,
				"--tools",
				"swarm_start,read",
				"--model",
				"fixture/example",
				...(mode === "json" ? ["--mode", "json"] : []),
				"-p",
				"/swarm parent only",
			],
			{
				cwd: dir,
				encoding: "utf8",
				timeout: 20_000,
				env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1" },
			},
		);
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		if (mode === "text") assert.equal(result.stdout.trim(), "done", result.stderr);
		else assert.match(result.stdout, /"agent_end"/);
		const requests = readFileSync(join(dir, "requests.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { authenticated: boolean; tools: string[]; last: string });
		assert.equal(requests.length, 5, JSON.stringify(requests));
		assert.ok(requests.every((r) => r.authenticated));
		assert.match(requests[0]!.last, /Use swarm_start.*\n\nparent only/);
		assert.ok(!requests[0]!.tools.includes("swarm_board"));
		assert.deepEqual(requests[1]!.tools.sort(), ["read", "swarm_board"]);
		assert.match(requests[1]!.last, /Assignment: inspect/);
		assert.match(requests[2]!.last, /evidence/);
		assert.match(requests[3]!.last, /User blocked the nested read/);
		const report = JSON.parse(requests[4]!.last) as Report;
		assert.equal(report.workers[0]?.answer, "worker answer");
		assert.deepEqual(report.notes, [{ author: "probe", text: "evidence" }]);
	});

test("RPC lists /swarm and handles limits without starting a model turn", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-swarm-rpc-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const js = /\.[cm]?js$/.test(cli);
	const result = spawnSync(
		js ? process.execPath : cli,
		[...(js ? [cli] : []), "--no-session", "--no-extensions", "--no-context-files", "-e", extension, "--mode", "rpc"],
		{
			cwd: dir,
			encoding: "utf8",
			timeout: 20_000,
			env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1" },
			input: `${[
				{ type: "get_commands" },
				{ type: "prompt", message: "/swarm limits workers=2" },
				{ type: "prompt", message: "/swarm limits" },
			]
				.map((event) => JSON.stringify(event))
				.join("\n")}\n`,
		},
	);
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /"name":"swarm"/);
	assert.equal(result.stdout.match(/Swarm limits/g)?.length, 2, result.stdout);
	assert.doesNotMatch(result.stdout, /agent_start/);
});
