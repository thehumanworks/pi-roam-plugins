import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";

const workflowDir = fileURLToPath(new URL("../", import.meta.url));

// Test-server provider records the exact requests and can stay in-flight for stop and restart tests.
export async function recordingProvider(dir: string) {
	const provider = join(dir, "test-model-provider");
	await mkdir(provider);
	await Promise.all([
		...["plugin.json", "contract.ts", "server.ts"].map(async (name) => {
			const text = (await readFile(join(TEST_MODEL_PROVIDER, name), "utf8"))
				.replaceAll("pi.test-model-provider", "nothumanwork.workflow-test-model")
				.replace('input: ["text", "image"],', 'input: id === "faux-1" ? ["text"] : ["text", "image"],');
			await writeFile(
				join(provider, name),
				name === "plugin.json" ? JSON.stringify({ ...JSON.parse(text), version: "0.1.0" }) : text,
			);
		}),
		symlink(join(workflowDir, "..", "node_modules"), join(dir, "node_modules"), "dir"),
	]);
	const events = join(dir, "requests.jsonl");
	await writeFile(
		join(provider, "worker.ts"),
		`import { appendFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT, contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall, GenerationTask } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { FAUX_PROVIDER, FauxModelProvider, SCRIPT_ENV } from "./contract.ts";
const record = (value) => appendFileSync(${JSON.stringify(events)}, JSON.stringify(value) + "\\n");
export default defineFacet((host, self) => {
  thingHarness(self, FauxModelProvider);
  contribute(host, "nothumanwork.workflow-test-model.requests", (part) => {
    const harness = part.registry(SessionHarness);
    part.contribute(ModelProviderCode, [{ kind: FauxModelProvider.name, load: async () => {
      const quick = fauxProvider({ provider: FAUX_PROVIDER });
      const slow = fauxProvider({ provider: FAUX_PROVIDER, tokensPerSecond: 25 });
      return { ...quick.provider, streamSimple: (model, context, options) => {
        const faux = JSON.stringify(context.messages).includes("STREAM_SLOWLY") ? slow : quick;
        faux.setResponses([async (_context, request) => {
          const serialized = JSON.stringify(context.messages);
          record({ kind: "request", model: model.id, account: JSON.parse(options?.env?.[SCRIPT_ENV] ?? "[]")[0], messages: context.messages, tools: [...(context.tools ?? []), ...context.messages.flatMap(m => m.toolsAdded ?? [])], thinking: request?.reasoning });
          if (serialized.includes("CHECK_AFTER_CRASH")) {
            const durable = harness.value.durable;
            const first = await durable.commit(async tx => (await tx.scanTasks({ kind: GenerationTask.definition.name }, 1)).items[0], BACKGROUND_CONTEXT);
            const settled = await durable.waitForTask(first.id, BACKGROUND_CONTEXT);
            record({ kind: "recovered", status: settled.state.outcome.status });
          }
          if (serialized.includes("STALL_FOR_STOP")) {
            request.signal.addEventListener("abort", () => record({ kind: "aborted" }), { once: true });
            await setTimeout(120000, undefined, { signal: request.signal });
          }
          if (serialized.includes("STREAM_SLOWLY")) return fauxAssistantMessage([
            fauxThinking("FIRST_THOUGHT about the moon. " + "Considering each line in turn. ".repeat(12)),
            fauxText("FIRST_LINE of the poem.\\n\\n" + "Silver light crosses the water. ".repeat(12) + "\\n\\nLAST_LINE"),
          ]);
          if (serialized.includes("RETURN_LONG_TEXT")) return fauxAssistantMessage("x".repeat(32769));
          if (serialized.includes("TRY_A_TOOL")) {
            if (context.messages.some(m => m.role === "toolResult")) return fauxAssistantMessage(serialized.includes("WORKFLOW_TOOL_OK") ? "Tool succeeded" : "Tool failed");
            return fauxAssistantMessage([fauxToolCall("bash", { command: "pwd; printf WORKFLOW_%s_OK TOOL" })], { stopReason: "toolUse" });
          }
          if (serialized.includes("FAIL_PRIVATELY")) return fauxAssistantMessage("", { stopReason: "error", errorMessage: "FIXTURE_RAW_PROVIDER_DETAIL" });
          return fauxAssistantMessage("Answered by " + model.id);
        }]);
        return faux.provider.streamSimple(model, context, options);
      }};
    }}]);
  });
});`,
	);
	return { provider, events };
}
