// A session's own worker holds the setting. The page never sees a credential.
import { bool, int, method, obj, opt, Session, SessionId, str, type Static } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelProviderInfo } from "@earendil-works/pi-roam/v1/providers";
import { persistentPlugin } from "./plugin.ts";

export function signedInWithChatGPT(info: ModelProviderInfo | undefined) {
  return info?.providerType === "openai" && info.method === "oauth" && info.status === "signedIn";
}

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
  methods: { set: method(obj({ enabled: bool(), provider: opt(str({ min: 1, max: 200 })) })) },
  ticks: { configure: { gives: ["status", "set"] } },
});
