import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { persistentPlugin } from "./plugin.ts";
import { PersistentButton } from "./roam/controls.tsx";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: persistentPlugin.id("toggle"), component: PersistentButton });
});
