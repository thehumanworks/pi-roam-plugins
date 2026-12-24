# Workflows

## [0.3.1]

Upgrades from 0.2.0 preserve the original workflow table and migrate agent approvals separately. Skip the withdrawn 0.3.0 build.

## [0.3.0]

Agent steps inherit their execution session’s tools, working directory and permissions. They can use tool results
across multiple turns while keeping separate conversation histories. Review prompts before running shared workflows.
Re-enable existing agent schedules and webhooks to approve tool access. Update webhook senders with the new token.

## [0.2.0]

Watch an agent step work. Its status stays a plain **Running** until you choose **Watch live**, which opens the step's
Pi session with its prompt, thinking, tool calls and messages as they arrive. **View session** opens it after the run.
Runs from earlier versions have no session link. Saved workflows and run history need no changes.

## [0.1.1]

Connected text can supply an agent's prompt. Leave Instructions blank to use the current run's value.
Canvas and Steps show the prompt source. Existing saved workflows need no changes.

## [0.1.0]

Create, share and run visual workflows from Pi Roam or chat. Connect triggers, text, files, images, Pi agents and text or JSON outputs.
