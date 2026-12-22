// Keep awake on the page: its row in Pi's Settings and its two commands.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { command, PiSettings, pageHold } from "@earendil-works/pi-roam/v1/web";
import { AllowSleep, AwakeCommands, AwakeRow, StayAwake } from "./awake-row.tsx";
import { messages } from "./messages.ts";
import { awakePlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(PiSettings, [{ slot: "this-pi", part: awakePlugin.id("row"), order: 20, component: AwakeRow }]);
	command(self, StayAwake);
	command(self, AllowSleep);
	pageHold(self, AwakeCommands);
	self.contribute(Translations, messages.translations);
});
