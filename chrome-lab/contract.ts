import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { lab } from "./plugin.ts";

export const SWITCHES = ["read", "click", "fill", "scroll"] as const;
export const LabTools = lab.thing("tools", toolSwitches(SWITCHES, "Chrome Lab demo tools"));
export const LabApp = lab.view("app");
