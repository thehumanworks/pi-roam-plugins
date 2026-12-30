import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, CheckRow, PublicIcon, plugin } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { LabApp, LabTools, SWITCHES } from "./contract.ts";
import { messages } from "./messages.ts";
import { Lab } from "./view.tsx";

const Pane = plugin("nothumanwork.chromelab").sidePart<undefined>("pane");
export default defineFacet((_host, self) => {
	const title = messages.message("title");
	self.contribute(Translations, messages.translations);
	appView(self, { id: LabApp, title, icon: PublicIcon, component: () => <Lab scope="" /> });
	self.contribute(SessionParts, [
		sidePart({
			token: Pane,
			title,
			icon: PublicIcon,
			component: ({ session }) => <Lab key={session} scope={session} />,
		}),
	]);
	switchesPage(self, LabTools, {
		makeRow: CheckRow,
		title: messages.message("tools"),
		icon: PublicIcon,
		switches: SWITCHES,
		note: messages.message("note"),
		hiddenLine: messages.message("hidden"),
		labels: {
			read: { label: messages.message("read") },
			click: { label: messages.message("click") },
			fill: { label: messages.message("fill") },
			scroll: { label: messages.message("scroll") },
		},
	});
});
