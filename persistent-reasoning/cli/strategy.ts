import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Event, State, Turn } from "../core/state.ts";

/** Only the session can change lifecycle state or authorize a new step. */
export interface Session {
  now(): number;
  state(): State;
  signal(): AbortSignal | undefined;
  admit(ctx: ExtensionContext): Turn | undefined;
  step(event: Event): State;
  render(ctx: ExtensionContext): void;
}
