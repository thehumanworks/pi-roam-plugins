// A session control, not a new thinking level or an override of prompt-template slash commands.
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, useAction, useHeld, useMessages, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useContext } from "react";
import { StartMode } from "./start-column.tsx";
import { starting } from "./start.ts";
import { messages } from "../messages.ts";
import { Control } from "../own.ts";
import styles from "../persistent.module.css";
import { utc } from "../core/budget.ts";

const read = ["status"] as const;

export function PersistentButton(props: ComposerButtonProps) {
  const start = useContext(StartMode);
  if (props.where.session) return <SessionButton {...props}/>;
  if (!start || (!start.eligible && !start.enabled)) return null;
  return <Toggle {...start} focus={props.focus} start/>;
}

function SessionButton({ where, focus }: ComposerButtonProps) {
  const { t } = useMessages(messages);
  const { session, conversation } = where;
  const [state, setState] = usePageSlot(starting, session);
  const notice = conversation === ROOT_MAIN ? state : undefined;
  const hold = useHeld(Control, !notice && session && conversation ? { session, conversation } : undefined, read);
  const action = useAction(hold.kind === "ready" ? hold.held : undefined);
  if (notice === "pending") return <output>{t("starting")}</output>;
  if (notice === "failed") {
    return <div className={styles.row}>
      <ErrorLine text={t("refused")}/>
      <button type="button" className={styles.toggle} onClick={() => setState(undefined)}>{t("dismiss")}</button>
    </div>;
  }
  if (hold.kind !== "ready") return null;
  const control = hold.held.can.configure;
  const status = hold.held.data.status;
  if (!control || !status || (!status.eligible && !status.enabled) ||
      String(status.conversation) !== where.conversation) return null;
  return <Toggle {...status} pending={action.pending} issue={action.error || status.issue} focus={focus}
    toggle={() => void action.run(ctx => control.set({ enabled: !status.enabled }, ctx))}/>;
}

function Toggle({ enabled, eligible, deadline = 0, pending, issue, focus, toggle, start }: {
  enabled: boolean; eligible: boolean; deadline?: number; pending?: boolean; issue?: string;
  focus(): void; toggle(): void; start?: boolean;
}) {
  const { t } = useMessages(messages);
  const error = issue || (!eligible ? t("change") : "");
  return <div className={styles.row} data-start={start || undefined}>
    <button type="button" className={styles.toggle} aria-pressed={enabled}
      disabled={pending || (enabled && deadline > 0)} title={enabled ? t("disable") : t("enable")}
      onClick={() => { toggle(); focus(); }}>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/>
      </svg>
      {enabled ? t("on") : t("off")}
    </button>
    {error ? <ErrorLine text={error}/> : enabled ?
      <span>{deadline ? `${t("until")} ${utc(deadline)}` : t("note")}</span> : null}
  </div>;
}
