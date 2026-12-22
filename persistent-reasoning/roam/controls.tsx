// A session control, not a new thinking level or an override of prompt-template slash commands.
import { ErrorLine, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "../messages.ts";
import { Control } from "../own.ts";
import styles from "../persistent.module.css";
import { utc } from "../core/budget.ts";

const read = ["status"] as const;

export function PersistentButton({ where, focus }: ComposerButtonProps) {
  const { t } = useMessages(messages);
  const { session, conversation } = where;
  const hold = useHeld(Control, session && conversation ? { session, conversation } : undefined, read);
  const action = useAction(hold.kind === "ready" ? hold.held : undefined);
  if (hold.kind !== "ready") return null;
  const control = hold.held.can.configure;
  const status = hold.held.data.status;
  if (!control || !status || (!status.eligible && !status.enabled) ||
      String(status.conversation) !== where.conversation) return null;
  const { enabled, deadline } = status;
  const issue = action.error || status.issue || (!status.eligible ? t("change") : "");
  return <div className={styles.row}>
    <button type="button" className={styles.toggle} aria-pressed={enabled}
      disabled={action.pending || (enabled && deadline > 0)} title={enabled ? t("disable") : t("enable")}
      onClick={() => {
        void action.run(ctx => control.set({ enabled: !enabled }, ctx));
        focus();
      }}>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/>
      </svg>
      {enabled ? t("on") : t("off")}
    </button>
    {issue ? <ErrorLine text={issue}/> : enabled ?
      <span>{deadline ? t("until") + " " + utc(deadline) : t("note")}</span> : null}
  </div>;
}
