import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { admits, controls } from "../access.ts";
import { decode, encode, Lease, manual } from "../lease.ts";
import { DEMO, type State } from "../own.ts";
import { desktopSize } from "../viewport.ts";

const id = "d44c1c4e-a274-423c-934d-7243c9052f66";
const other = "3dc986c1-b9aa-4bbc-9133-4a9f81556f81";
const offer = { type: "offer", id, origin: DEMO };
const read = { kind: "read" } as const;
const page = { kind: "page", text: "π sample", controls: [] };
const result = { type: "result", id, seq: 1, answer: page };

function setup(t: TestContext, scope = "first") {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1800000000000 });
	const sent: unknown[] = [];
	const states: State[] = [];
	const lease = new Lease(
		scope,
		(m) => sent.push(m),
		(s) => states.push(s),
	);
	t.after(() => lease.close());
	return { lease, sent, state: () => states.at(-1) };
}

test("desktop sizing keeps Chrome's toolbar inside a phone or narrow session pane", () => {
	assert.deepEqual(desktopSize(434, 844), { w: 540, h: 1050 });
	assert.deepEqual(desktopSize(390, 662), { w: 540, h: 917 });
	assert.deepEqual(desktopSize(740, 230), { w: 1480, h: 460 });
	assert.deepEqual(desktopSize(1470, 838), { w: 1470, h: 838 });
	assert.deepEqual(desktopSize(4000, 3000), { w: 1920, h: 1440 });
});

test("a viewer must match the exact owner, sign-in and live ticket; decisions also match scope", (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 100 });
	const seat = { person: ids.person("p"), signIn: ids.signIn("sign-in"), scope: "first" };
	const ticket = { viewer: "v", seat, deadline: 200 };
	const principal = { kind: "person", ...seat };
	assert.equal(admits(ticket, "v", principal), true);
	assert.equal(controls(ticket, "v", seat), true);
	assert.equal(admits(ticket, "v"), false);
	assert.equal(admits(ticket, "v", { ...principal, kind: "worker" }), false);
	assert.equal(admits(ticket, "v", { kind: "person", person: seat.person }), false);
	assert.equal(admits(ticket, "other", principal), false);
	assert.equal(controls(ticket, "other", seat), false);
	for (const patch of [{ person: ids.person("other") }, { signIn: ids.signIn("new") }]) {
		assert.equal(admits(ticket, "v", { ...principal, ...patch }), false);
		assert.equal(controls(ticket, "v", { ...seat, ...patch }), false);
	}
	assert.equal(controls(ticket, "v", { ...seat, scope: "second" }), false);
	t.mock.timers.setTime(200);
	assert.equal(admits(ticket, "v", principal), false);
});

test("native frames: little-endian byte length, partial headers and split Unicode, multiple results", () => {
	const frames = Buffer.concat([encode(offer), encode(result), encode({ type: "end" })]);
	assert.equal(encode(result).readUInt32LE(), Buffer.byteLength(JSON.stringify(result)));
	for (const size of [1, 2, 3, 4, 17, 128, frames.length]) {
		const got: unknown[] = [];
		const push = decode((m) => got.push(m));
		for (let i = 0; i < frames.length; i += size) push(frames.subarray(i, i + size));
		assert.deepEqual(got, [offer, result, { type: "end" }]);
	}
});

test("native frames: reject zero, oversized, malformed JSON and invalid UTF-8; no partial delivery", () => {
	const got: unknown[] = [];
	for (const bytes of [
		[0, 0, 0, 0],
		[1, 0, 2, 0],
		[1, 0, 0, 0, 123],
		[3, 0, 0, 0, 34, 255, 34],
	]) {
		assert.throws(() => decode((m) => got.push(m))(Buffer.from(bytes)));
	}
	assert.throws(() => encode("x".repeat(128 * 1024)));
	decode((m) => got.push(m))(encode(offer).subarray(0, -1));
	assert.deepEqual(got, []);
});

test("the standalone app can never grant a worker access", async (t) => {
	const { lease, sent } = setup(t, "");
	assert.throws(() => lease.receive(offer));
	assert.equal(lease.decide(id, true), false);
	assert.deepEqual(await lease.act("", read), manual);
	assert.deepEqual(sent, []);
});

test("only the local fixture can offer; only one outstanding offer; stale approvals do not transfer", async (t) => {
	const { lease, sent, state } = setup(t);
	assert.throws(() => lease.receive({ ...offer, origin: "https://example.org" }));
	assert.throws(() => lease.receive({ ...offer, id: "a".repeat(36) }));
	assert.throws(() => lease.receive({ type: "grant", id, expires: Date.now() + 10 }));
	assert.deepEqual(await lease.act("first", read), manual);
	lease.receive(offer);
	assert.throws(() => lease.receive({ ...offer, id: other }));
	assert.equal(state()?.phase, "pending");
	assert.deepEqual(await lease.act("first", read), manual);
	assert.equal(lease.decide(other, true), false);
	assert.deepEqual(sent, []);
	assert.equal(lease.decide(id, false), true);
	assert.deepEqual(sent.at(-1), { type: "stop", id });
	lease.receive({ ...offer, id: other });
	assert.equal(lease.decide(id, true), false);
	t.mock.timers.tick(60000);
	assert.equal(state()?.phase, "idle");
	assert.equal(lease.decide(other, true), false);
});

test("one session, one request at a time, no extension or renewal beyond 30 minutes", async (t) => {
	const { lease, sent, state } = setup(t);
	lease.receive(offer);
	assert.equal(lease.decide(id, true), true);
	const expires = state()!.expires;
	assert.ok(expires > Date.now() && expires <= Date.now() + 1800000);
	assert.equal(lease.decide(id, true), false);
	assert.deepEqual(await lease.act("second", read), manual);
	assert.deepEqual(sent, [{ type: "grant", id, expires }]);
	const first = lease.act("first", read);
	assert.deepEqual(sent.at(-1), { type: "act", id, seq: 1, action: read });
	assert.deepEqual(await lease.act("first", read), { kind: "retry" });
	lease.receive({ ...result, id: other });
	lease.receive(result);
	assert.deepEqual(await first, page);
	t.mock.timers.tick(1800000);
	assert.equal(state()?.phase, "idle");
	assert.deepEqual(await lease.act("first", read), manual);
});

for (const reason of [
	"disconnect",
	"owner stop",
	"extension stop",
	"port closed",
	"timeout",
	"wrong sequence",
	"manual",
	"abort",
	"late reply",
]) {
	test(`an in-flight action returns no page on ${reason}`, async (t) => {
		const { lease, state } = setup(t);
		const agent = new AbortController();
		lease.receive(offer);
		lease.decide(id, true);
		const answer = lease.act("first", read, agent.signal);
		switch (reason) {
			case "disconnect":
				lease.close();
				break;
			case "owner stop":
				lease.decide(id, false);
				break;
			case "extension stop":
				lease.receive({ type: "stop", id });
				break;
			case "port closed":
				lease.receive({ type: "end" });
				break;
			case "timeout":
				t.mock.timers.tick(5000);
				break;
			case "wrong sequence":
				lease.receive({ ...result, seq: 2 });
				break;
			case "manual":
				lease.receive({ ...result, answer: manual });
				break;
			case "abort":
				agent.abort();
				break;
			case "late reply":
				t.mock.timers.setTime(state()!.expires);
				break;
		}
		lease.receive(result);
		assert.deepEqual(await answer, manual);
		assert.equal(state()?.phase, "idle");
		assert.deepEqual(await lease.act("first", read), manual);
	});
}
