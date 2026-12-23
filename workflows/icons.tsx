import { AutoAwesomeIcon, BoltIcon, DataObjectIcon, DescriptionIcon } from "@earendil-works/pi-roam/v1/web";
import type { Step } from "./schema.ts";

const icons = { trigger: BoltIcon, input: DescriptionIcon, agent: AutoAwesomeIcon, output: DataObjectIcon };
export function StepIcon({ kind }: { kind: Step["kind"] }) {
	const Icon = icons[kind];
	return <Icon />;
}
