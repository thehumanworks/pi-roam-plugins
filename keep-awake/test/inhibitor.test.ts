// The inhibitor's process: which program each system gets, and how a run starts, stops and says why it ended.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inhibitorFor, runInhibitor } from "../inhibitor.ts";

const forever = [process.execPath, "-e", "setInterval(() => {}, 1000)"] as const;

describe("inhibitorFor", () => {
	it("follows Pi's process on macOS and Linux, and knows no program elsewhere", () => {
		assert.deepEqual(inhibitorFor("darwin", 42), ["/usr/bin/caffeinate", "-i", "-w", "42"]);
		assert.ok(inhibitorFor("linux", 42)?.includes("--pid=42"));
		assert.equal(inhibitorFor("win32", 42), undefined);
	});
});

describe("runInhibitor", () => {
	it("says once it runs, and stops the program when it is aborted", async () => {
		const stop = new AbortController();
		const started = Promise.withResolvers<void>();
		const ended = runInhibitor(forever, started.resolve, stop.signal);
		await started.promise;
		stop.abort();
		await ended;
	});

	it("answers the program's complaint, or how it ended", async () => {
		const { signal } = new AbortController();
		const run = (code: string) => runInhibitor([process.execPath, "-e", code], () => {}, signal);
		assert.equal(await run("console.error('no permission'); process.exit(1)"), "no permission");
		assert.match(await run("process.exit(3)"), /ended \(3\)$/);
	});

	it("answers why a missing program did not start", async () => {
		const { signal } = new AbortController();
		const why = await runInhibitor(["/no/such/program"], () => assert.fail("it never runs"), signal);
		assert.match(why, /ENOENT/);
	});
});
