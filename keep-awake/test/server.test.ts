// The switch on a real server: off at first, the owner's to turn, and the system's own inhibitor running only while on.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sleep, until } from "@earendil-works/pi-roam/v1";
import { owner, person, refused, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { KeepAwake } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
beforeEach(async () => {
	t = await testServer({ plugins: [ROOT] }, context);
});
afterEach(() => t?.close(context));

/** Whether a `caffeinate` following this process runs now. */
function caffeinated(): boolean {
	return spawnSync("/usr/bin/pgrep", ["-f", `caffeinate -i -w ${process.pid}$`]).status === 0;
}

it("keeps the Mac awake while on, and lets it sleep once off", { skip: process.platform !== "darwin" }, async () => {
	const client = await t.client(await owner(t, context), context);
	await client.root(async (ctx) => {
		const awake = await ctx.get(KeepAwake, {});
		assert.equal(awake.enabled.value, false);
		assert.equal(awake.status.value.kind, "off");
		assert.equal(caffeinated(), false);

		await awake.setEnabled({ enabled: true }, ctx);
		await until(awake.status, (status) => status.kind === "on", within("it to be on", ctx));
		assert.equal(caffeinated(), true);

		await awake.setEnabled({ enabled: false }, ctx);
		await until(awake.status, (status) => status.kind === "off", within("it to be off", ctx));
		while (caffeinated()) await sleep(20, within("caffeinate to end", ctx));
	}, context);
});

it("is the owner's alone", async () => {
	const client = await t.client(await person(t, { name: "Ann" }, context), context);
	await client.root((ctx) => refused(ctx.get(KeepAwake, {})), context);
});
