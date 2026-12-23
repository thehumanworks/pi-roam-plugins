import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { appView, CallSplitIcon, pageHold, Recommended, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { WorkflowMake, Workflows } from "./app.tsx";
import { WorkflowKind, WorkflowsApp, WorkflowView } from "./contract.ts";
import { DraftWarning, Editor, READ } from "./editor.tsx";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	pageHold(self, DraftWarning);
	thingPage(self, WorkflowKind, {
		title: messages.message("title"),
		icon: CallSplitIcon,
		views: [
			{
				id: WorkflowView,
				title: messages.message("title"),
				area: "main",
				component: Editor,
				read: READ,
				keepMounted: true,
			},
		],
		make: { component: WorkflowMake },
	});
	appView(self, { id: WorkflowsApp, title: messages.message("app"), icon: CallSplitIcon, component: Workflows });
	thingMention(self, WorkflowKind, { title: messages.message("title"), icon: CallSplitIcon });
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [WorkflowKind] },
		{ place: Project, kinds: [WorkflowKind] },
	]);
	self.contribute(Translations, messages.translations);
});
