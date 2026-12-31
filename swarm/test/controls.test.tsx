import assert from "node:assert/strict";
import { test } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer, type ComposerHandle } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { createRef } from "react";
import type { Limits } from "../core/types.ts";
import { Control } from "../own.ts";
import web from "../web.tsx";

test("the composer validates limits, saves only filled fields and resets the session", async () => {
	const workspace = ids.workspace("pi");
	const session = ids.session("session");
	const state = standInValue<Limits>({});
	const page = await pageStandIns(
		{
			tree: { workspace, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [
				{
					session,
					serve: (host) =>
						host.serve(
							Control,
							(_args, _who, _grant, self) => ({
								limits: () => state.watch(self),
								set: async (limits) => {
									state.set(limits);
									return null;
								},
							}),
							{ admit: () => constant(allow({ granted: ["configure" as const] })) },
						),
				},
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "nothumanwork.swarm", facet: web }],
			address: "/",
		},
		ctx,
	);
	try {
		const handle = createRef<ComposerHandle>();
		const sends: unknown[] = [];
		page.render(
			<Composer
				ref={handle}
				draft="session/1"
				slots={["below", "suggestions"]}
				where={{ workspace, session, conversation: ids.conversation("1") }}
				send={async (parts) => {
					sends.push(parts);
				}}
			/>,
		);
		const { screen, user } = page;
		const trigger = await screen.findByRole("button", { name: /Swarm No limit/ });
		handle.current!.fill("Keep this draft");
		await user.click(trigger);
		const workers = await screen.findByLabelText("Workers per run");
		await user.type(workers, "0");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByText(/positive whole numbers/);
		assert.deepEqual(state.value, {});
		await user.clear(workers);
		await user.type(workers, "5");
		await user.type(screen.getByLabelText("Workers at once"), "2{Enter}");
		await screen.findByRole("button", { name: /Workers per run 5 · Workers at once 2/ });
		assert.deepEqual(state.value, { workers: 5, parallel: 2 });
		await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
		await user.click(trigger);
		assert.equal((await screen.findByLabelText<HTMLInputElement>("Workers per run")).value, "5");
		await user.click(await screen.findByRole("button", { name: "Reset limits" }));
		await screen.findByRole("button", { name: /Swarm No limit/ });
		assert.deepEqual(state.value, {});
		assert.deepEqual(sends, []);
		await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
		assert.equal(screen.getByRole("textbox", { name: "Message" }).textContent, "Keep this draft");
		handle.current!.fill("/swa");
		await user.click(await screen.findByText("swarm"));
		await user.click(screen.getByRole("button", { name: "Send" }));
		assert.deepEqual(sends, [["/swarm "]]);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(ctx);
	}
});
