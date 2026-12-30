// Roam 1.10–1.11 gives composer parts only `where`, insert and focus. The start
// screen's ModelPicker and send/handOver belong to the Composer in TranscriptColumn.
// Keep the host's composer, ref, picker, session creation, navigation and uploads.
import { idOf } from "@earendil-works/pi-roam/v1";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { useHost, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, type ModelPickerProps } from "@earendil-works/pi-roam/v1/web/providers";
import { Composer, type ComposerProps, type TranscriptColumnProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { Children, cloneElement, createContext, Fragment, isValidElement, type ReactElement, type ReactNode, useState } from "react";
import { ASTRA } from "../core/astra.ts";
import { messages } from "../messages.ts";
import { signedInWithChatGPT } from "../own.ts";
import styles from "../persistent.module.css";
import { persistentSend } from "./start.ts";

export const StartMode = createContext<{
  enabled: boolean; eligible: boolean; toggle(): void;
} | undefined>(undefined);

const openai = builtInKindOf("openai")!;

function Start({ composer, picker }: { composer: ReactElement<ComposerProps>; picker: ModelPickerProps }) {
  const { where: { workspace }, send } = composer.props;
  const { value, models } = picker;
  const { t } = useMessages(messages);
  const host = useHost();
  const providers = useThings(workspace, { kind: openai });
  const row = providers.kind === "ready" && value?.model === ASTRA &&
    models?.some(p => p.provider === value.provider && p.models.some(m => m.model === ASTRA))
    ? providers.rows.find(p => p.thing === value.provider && !p.hidden) : undefined;
  const hold = useThing(openai, workspace, row && idOf(openai, row), ["info"]);
  const info = hold.kind === "ready" ? hold.held.data.info : undefined;
  const provider = signedInWithChatGPT(info) ? value?.provider : undefined;
  // A picker change must not silently route an opted-in draft through another account.
  const [selected, select] = useState<string>();
  const enabled = selected !== undefined;
  const eligible = !!provider && (!enabled || provider === selected);
  const toggle = () => select(enabled ? undefined : provider);
  let submit = send;
  if (enabled) {
    submit = eligible ? persistentSend(host, send, selected, t("refused")) :
      async () => { throw new Error(t("change")); };
  }
  return <StartMode.Provider value={{ enabled, eligible, toggle }}>
    {cloneElement(composer, { send: submit })}
  </StartMode.Provider>;
}

// Tokens are bundled independently per plugin. Compare their public names, not
// function identity. Leave everything outside a start composer alone.
function withStart(child: ReactNode): ReactNode {
  // Walk layout markup, not other components. Do not depend on a specific div or depth.
  if (isValidElement<{ children?: ReactNode }>(child) && (typeof child.type === "string" || child.type === Fragment)) {
    const { children } = child.props;
    return children == null ? child : cloneElement(child, {}, Children.map(children, withStart));
  }
  if (!isValidElement<ComposerProps>(child) || typeof child.type !== "function" ||
      child.type.name !== Composer.name || child.props.where.session) return child;
  const { footer, draft } = child.props;
  if (!isValidElement<ModelPickerProps>(footer) || typeof footer.type !== "function" ||
      footer.type.name !== ModelPicker.name) return child;
  return <Start key={draft} composer={child} picker={footer.props}/>;
}

export function StartColumn({ children }: TranscriptColumnProps) {
  return <div className={styles.host}>
    <div className={styles.column}>{Children.map(children, withStart)}</div>
  </div>;
}
