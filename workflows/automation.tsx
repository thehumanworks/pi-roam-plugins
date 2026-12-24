import { useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Saved, WorkflowId } from "./contract.ts";
import type { EditorProps } from "./editor.tsx";
import { automationIssue, needsEventPrompt, trigger } from "./graph.ts";
import { workflowsPlugin } from "./plugin.ts";
import { Copy } from "./runs.tsx";
import s from "./workflows.module.css";

type Props = { workflow: WorkflowId; saved: Saved; dirty: boolean; manage: EditorProps["held"]["can"]["manage"] };
export function Automation({ workflow, saved, dirty, manage }: Props) {
	const action = useAction(manage);
	const [issued, setIssued] = useState<{ generation: string; token: string } | null>(null);
	const [confirm, setConfirm] = useState(false);
	const mode = trigger(saved.graph)?.mode;
	const webhook = mode === "webhook";
	const current =
		issued && manage && webhook && saved.enabled && issued.generation === saved.generation ? issued : null;
	useEffect(() => {
		if (issued && !current) setIssued(null);
	}, [issued, current]);
	const consumesEvent = saved.graph.edges.some(
		(e) => e.from === trigger(saved.graph)?.id && saved.graph.nodes.some((n) => n.id === e.to && n.kind !== "input"),
	);
	const issue = automationIssue(saved.graph);
	const apply = async (enabled: boolean) => {
		if (!manage) return;
		const result = await action.run((ctx) => manage.automate({ enabled, revision: saved.revision }, ctx));
		if (result.kind === "done") {
			setConfirm(false);
			const { generation, token } = result.value;
			setIssued(token && generation ? { generation, token } : null);
		}
	};
	const path = `/${workflowsPlugin.name}/hooks/${workflow}`;
	return (
		<div className={s.stack}>
			<strong>Automatic runs</strong>
			<p>
				{saved.enabled
					? saved.nextAt
						? `Next run: ${new Date(saved.nextAt).toLocaleString()}`
						: "Webhook is active."
					: "Off"}
			</p>
			{dirty ? (
				<p>Save before enabling. Saving always turns off automatic runs.</p>
			) : !manage ? (
				<p>Only a workflow admin can enable, rotate or disable this trigger.</p>
			) : (
				<>
					{issue && <p>{issue}</p>}
					{webhook && !consumesEvent && (
						<div className={s.notice}>
							This workflow ignores the request body and uses saved inputs. To use the payload, connect the
							trigger directly to an agent or output.
						</div>
					)}
					{webhook && needsEventPrompt(saved.graph) && (
						<div className={s.notice}>
							The webhook body becomes an agent prompt. Only give the token to trusted senders.
						</div>
					)}
					{confirm ? (
						<div className={s.stack}>
							<div className={s.notice}>
								This revision will run as you, without asking again.{" "}
								{webhook
									? "Anyone with the new token can start runs. The old token stops working. "
									: "Pi must be awake. "}
								{saved.graph.nodes.some((node) => node.kind === "agent") &&
									"Agent steps can use all tools available in this session or the private session created at activation, including file edits and commands. Pi keeps that session and its model usage after you disable it. Runs can incur charges."}
							</div>
							<div className={s.row}>
								<button
									type="button"
									disabled={action.pending}
									className={s.quiet}
									onClick={() => setConfirm(false)}
								>
									Cancel
								</button>
								<button
									type="button"
									data-confirm-trigger=""
									className={s.primary}
									disabled={action.pending}
									onClick={() => void apply(true)}
								>
									Confirm
								</button>
							</div>
						</div>
					) : (
						<>
							{(!saved.enabled || webhook) && (
								<button
									type="button"
									data-enable=""
									className={s.secondary}
									disabled={!!issue || action.pending}
									onClick={() => setConfirm(true)}
								>
									{saved.enabled ? "Rotate token" : webhook ? "Enable webhook" : "Enable schedule"}
								</button>
							)}
							{saved.enabled && (
								<button
									type="button"
									className={s.danger}
									disabled={action.pending}
									onClick={() => void apply(false)}
								>
									Disable {mode}
								</button>
							)}
						</>
					)}
					{saved.enabled && webhook && (
						<div className={s.stack}>
							<p>
								POST to this path on your Pi using HTTPS or loopback. Enabling a webhook does not expose Pi to
								the internet.
							</p>
							<code className={s.code}>{path}</code>
							<Copy value={path} label="Copy path" />
							<p>
								Use Authorization: Bearer TOKEN, a unique Idempotency-Key and Content-Type: application/json or
								text/plain. Maximum 32 KiB.
							</p>
							{current && (
								<>
									<strong>Save this token now. It appears only here.</strong>
									<code data-webhook-token="" className={s.code}>
										{current.token}
									</code>
									<Copy value={current.token} label="Copy token" />
								</>
							)}
						</div>
					)}
					{action.error && (
						<div role="alert" className={s.error}>
							{action.error}
						</div>
					)}
				</>
			)}
		</div>
	);
}
