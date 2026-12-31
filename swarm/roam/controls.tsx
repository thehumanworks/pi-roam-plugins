import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { ErrorLine, Popover, useAction, useHeld, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps, TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import type { Limits } from "../core/types.ts";
import { messages } from "../messages.ts";
import { Control } from "../own.ts";
import styles from "../swarm.module.css";

export function SwarmSource({ query, report }: TextSourceProps) {
	const { t } = useMessages(messages);
	const hint = t("hint");
	useEffect(() => {
		const score = rankLabel(query, "swarm");
		const item = { key: "swarm", label: "swarm", insert: "/swarm ", score, hint };
		report({ query, items: score ? [item] : [], done: true });
	}, [query, report, hint]);
	return null;
}

const read = ["limits"] as const;
const fields = ["workers", "parallel", "turns"] as const;

export function SwarmButton({ where: { session } }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(Control, session ? { session } : undefined, read);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const popup = usePopup();
	const [invalid, setInvalid] = useState(false);
	const control = held?.can.configure;
	const limits = held?.data.limits;
	if (!control || !limits) return null;
	const summary = fields
		.filter((key) => limits[key])
		.map((key) => `${t(key)} ${limits[key]}`)
		.join(" · ");
	const save = (next: Limits) => {
		setInvalid(false);
		void action
			.run((ctx) => control.set(next, ctx))
			.then((result) => {
				if (result.kind === "done") popup.onOpenChange(false);
			});
	};
	return (
		<Popover.Root popup={popup} modal="trap-focus">
			<Popover.Trigger className={styles.trigger} onClick={() => setInvalid(false)}>
				<svg
					width="16"
					height="16"
					viewBox="0 0 20 20"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					aria-hidden="true"
				>
					<path d="M10 7v3m-6 3v-3h12v3" strokeLinejoin="round" />
					<circle cx="10" cy="4" r="3" />
					<circle cx="4" cy="16" r="3" />
					<circle cx="16" cy="16" r="3" />
				</svg>
				{t("name")} <span>{summary || t("unlimited")}</span>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top" sideOffset={8}>
					<Popover.Popup className={styles.popup}>
						<Popover.Title>{t("title")}</Popover.Title>
						<Popover.Description>{t("description")}</Popover.Description>
						<form
							className={styles.form}
							onSubmit={(event) => {
								event.preventDefault();
								event.stopPropagation();
								const form = new window.FormData(event.currentTarget);
								const values: Limits = {};
								for (const key of fields) {
									const raw = String(form.get(key)).trim();
									if (!raw) continue;
									if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
										setInvalid(true);
										return;
									}
									values[key] = Number(raw);
								}
								save(values);
							}}
						>
							{fields.map((key) => (
								<label key={key}>
									{t(key)}
									<input
										name={key}
										inputMode="numeric"
										placeholder={t("unlimited")}
										defaultValue={limits[key]}
										disabled={action.pending}
									/>
								</label>
							))}
							<ErrorLine text={invalid ? t("invalid") : action.error} />
							<div className={styles.actions}>
								<button type="button" disabled={action.pending} onClick={() => save({})}>
									{t("reset")}
								</button>
								<button type="submit" disabled={action.pending}>
									{t("save")}
								</button>
							</div>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
