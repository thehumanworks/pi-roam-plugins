import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { type InputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { WorkspaceMention } from "@earendil-works/pi-roam/v1/mentions";
import { ids, owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, type UserMessage } from "@earendil-works/pi-roam/v1/worker";
import { swarmPrompt } from "../core/commands.ts";
import { Control } from "../own.ts";
import { withRoam } from "./roam-fixture.ts";

test("only a person can set session limits and they persist across restart", () =>
	withRoam(async (h, server) => {
		const principal = await owner(server, ctx);
		const params = { session: h.session };
		await assert.rejects(
			h.host.root(
				async (call) => {
					const control = await call.get(Control, params);
					await control.set!({ workers: 9 }, call);
				},
				ctx,
				{ principal: { kind: "worker", session: h.session } },
			),
		);
		await h.host.root(
			async (call) => {
				const view = await call.get(Control, params);
				assert.deepEqual(view.limits!.value, {});
				await view.set!({ workers: 4, parallel: 1 }, call);
				await until(view.limits!, (v) => v.parallel === 1, call);
			},
			ctx,
			{ principal },
		);
		await h.restart(ctx);
		await h.host.root(
			async (call) => {
				const view = await call.get(Control, params);
				assert.deepEqual(view.limits!.value, { workers: 4, parallel: 1 });
				await view.set!({}, call);
				await until(view.limits!, (v) => v.workers === undefined, call);
				assert.deepEqual(view.limits!.value, {});
			},
			ctx,
			{ principal },
		);
	}));

test("/swarm expands only a person's typed command, preserving chat and mentions", () =>
	withRoam(async (h, server) => {
		const principal = await owner(server, ctx);
		const open = await h.harness(ctx);
		await open.ready(ctx);
		const main = await open.durable.root(ctx);
		const author = { kind: "person", person: principal.person, name: "Sam" } as const;
		async function send(sender: InputAuthor, text: string, expected = text) {
			const draft = inputDraft(
				sender,
				text,
				[
					{
						mention: {
							type: WorkspaceMention.name,
							subject: { workspace: h.workspace },
							label: "notes",
							at: text.indexOf("@notes"),
							end: text.length,
							outcome: "expanded",
						},
						content: [{ type: "text", text: "/swarm from the attachment" }],
					},
				],
				undefined,
				{ text: "/swarm from chat", messages: 1 },
			);
			let delivered: UserMessage | undefined;
			h.respond([
				(request) => {
					delivered = request.messages.findLast((m) => m.role === "user");
					return fauxAssistantMessage("ok");
				},
			]);
			assert.equal((await (await main.submit(draft, ctx)).wait(ctx)).status, "done");
			assert.deepEqual(delivered?.content, draft.content.with(2, { type: "text", text: expected }));
		}
		await send(author, "/swarm Review @notes", swarmPrompt("Review @notes"));
		await send(author, "/swarmy Review @notes");
		await send({ kind: "plugin", plugin: ids.plugin("pi.example"), name: "Webhook" }, "/swarm Review @notes");
	}));
