// The scheduled tasks on the page: the kind's view and make form, the Scheduled app, a run's message in a transcript,
// and a task as a mention.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { appView, CalendarMonthIcon, Recommended, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { ScheduledAppView } from "./app.tsx";
import { RunEntry, RunNoteEntry, ScheduledApp, TaskKind, TaskView } from "./contract.ts";
import { messages } from "./messages.ts";
import { RunEntryBody, RunNoteLine } from "./run-entry.tsx";
import { TaskMake } from "./task-form.tsx";
import { TASK_READ, TaskScreen } from "./task-screen.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, TaskKind, {
		title: messages.message("kindTitle"),
		icon: CalendarMonthIcon,
		views: [{ id: TaskView, title: messages.message("view"), area: "main", component: TaskScreen, read: TASK_READ }],
		make: { component: TaskMake },
	});
	appView(self, {
		id: ScheduledApp,
		title: messages.message("app"),
		icon: CalendarMonthIcon,
		component: ScheduledAppView,
	});
	thingMention(self, TaskKind, { title: messages.message("kindTitle"), icon: CalendarMonthIcon });
	entryRenderer(self, RunEntry, RunEntryBody);
	entryRenderer(self, RunNoteEntry, RunNoteLine);
	self.contribute(Recommended, [
		{ place: SessionWorkspace, kinds: [TaskKind] },
		{ place: Project, kinds: [TaskKind] },
	]);
	self.contribute(Translations, messages.translations);
});
