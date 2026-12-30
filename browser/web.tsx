import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, CheckRow, PublicIcon, plugin, type ThingViewProps, thingPage } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { BrowserApp, BrowserShortcut, BrowserTools, ShortcutView, SWITCHES } from "./contract.ts";
import { messages } from "./messages.ts";
import { BrowserView } from "./view.tsx";

function Shortcut({ held }: ThingViewProps<typeof BrowserShortcut, ["scope"]>) {
	return <BrowserView key={held.data.scope} scope={held.data.scope} />;
}

const Pane = plugin("nothumanwork.browser").sidePart<undefined>("pane");
export default defineFacet((_host, self) => {
	const title = messages.message("title");
	self.contribute(Translations, messages.translations);
	appView(self, { id: BrowserApp, title, icon: PublicIcon, component: () => <BrowserView scope="" /> });
	thingPage(self, BrowserShortcut, {
		title,
		icon: PublicIcon,
		face: { share: false },
		views: [{ id: ShortcutView, title, area: "main", component: Shortcut, read: ["scope"] }],
	});
	self.contribute(SessionParts, [
		sidePart({
			token: Pane,
			title,
			icon: PublicIcon,
			component: ({ session }) => <BrowserView key={session} scope={session} />,
		}),
	]);
	switchesPage(self, BrowserTools, {
		makeRow: CheckRow,
		title: messages.message("tools"),
		icon: PublicIcon,
		switches: SWITCHES,
		note: messages.message("note"),
		hiddenLine: messages.message("hidden"),
		labels: {
			open: { label: messages.message("propose") },
			read: { label: messages.message("read") },
			navigate: { label: messages.message("navigate") },
			click: { label: messages.message("click") },
			fill: { label: messages.message("fill") },
			scroll: { label: messages.message("scroll") },
		},
	});
});
