import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRoot } from "./plugin-root.ts";

export async function withRoam(run: (h: TestHarness, server: TestServer) => Promise<void>, root = pluginRoot()) {
	// The worker under test loads only subagents. Omit other AgentTools kinds that would
	// otherwise advertise bindings for worker facets this fixture does not install.
	const server = await testServer(
		{
			plugins: [root, TEST_MODEL_PROVIDER],
			leaveOut: [
				"agent-to-agent",
				"context",
				"control",
				"docs",
				"model-tools",
				"ports",
				"terminals",
				"tools",
				"vcs",
			],
		},
		ctx,
	);
	try {
		const h = await testHarness(
			server,
			{ plugins: [root, builtInPlugin("subagents")], settings: "agent thing" },
			ctx,
		);
		try {
			await run(h, server);
			assert.deepEqual(h.errors, []);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
}
