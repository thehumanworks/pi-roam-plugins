import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";
import { SwarmButton, SwarmSource } from "./roam/controls.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, {
		slot: "suggestions",
		part: swarmPlugin.id("command"),
		trigger: { character: "/", position: "start" },
		completes: { kind: "text", title: messages.message("name"), source: SwarmSource },
	});
	composerPart(self, { slot: "below", part: swarmPlugin.id("limits"), component: SwarmButton });
});
