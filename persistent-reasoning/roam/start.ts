// The start screen makes the session and navigates immediately. Delay only the handover
// of this message (including any held uploads), never a subsequent session's send.
import { type Host, type Principal, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { plugin, slotOf } from "@earendil-works/pi-roam/v1/web";
import type { ComposerProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { Control } from "../own.ts";

export const starting = plugin("nothumanwork.persistent").pageSlot<"pending" | "failed" | undefined>(
  "starting", { initial: undefined },
);

type Send = ComposerProps["send"];

export function persistentSend<P extends Principal>(host: Host<P>, send: Send, provider: string, refused: string): Send {
  return async (parts, how, ctx, handOver) => {
    if (!handOver) throw new Error(refused);
    let made: SessionId | undefined;
    await send(parts, how, ctx, session => { made ??= session; });
    if (!made) throw new Error(refused);
    const state = slotOf(host, starting, made);
    state.set("pending");
    try {
      const ref = await host.get(Control, { session: made, conversation: ROOT_MAIN }, ctx);
      try {
        const control = withTicks(ref, "configure");
        if (!control) throw new Error(refused);
        await control.set({ enabled: true, provider }, ctx);
        handOver(made);
      } finally {
        ref.release();
      }
      state.remove();
    } catch (error) {
      // Reject before handOver so Roam restores the original draft and pending files.
      state.set("failed");
      throw error;
    }
  };
}
