import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { componentOf, Components } from "@earendil-works/pi-roam/v1/web";
import { composerPart, TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { StartColumn } from "./roam/start-column.tsx";
import { messages } from "./messages.ts";
import { persistentPlugin } from "./plugin.ts";
import { PersistentButton } from "./roam/controls.tsx";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(TranscriptColumn, StartColumn, { replaces: true })]);
  composerPart(self, { slot: "below", part: persistentPlugin.id("toggle"), component: PersistentButton });
});
