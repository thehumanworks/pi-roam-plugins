// A session's own worker holds the setting. The page sees no credential or provider details.
import { bool, int, method, obj, Session, SessionId, str, type Static } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { persistentPlugin } from "./plugin.ts";

export const Status = obj({
  conversation: int(), eligible: bool(), enabled: bool(), deadline: int(), issue: str(),
});
export type Status = Static<typeof Status>;

export const Control = persistentPlugin.remote("control", {
  version: 2,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { status: Status },
  methods: { set: method(obj({ enabled: bool() })) },
  ticks: { configure: { gives: ["status", "set"] } },
});
