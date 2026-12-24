# Workflows

In **Plugins → Add plugin**, enter `git:github.com/thehumanworks/pi-roam-plugins@workflows-v0.3.0`.
This tag contains Workflows alone. Alternatively, unpack the ready-to-use folder from the GitHub release and add its full path.

**Upgrading from 0.2 or earlier:** Review and re-enable schedules and webhooks that run agents. Their previous
approval did not include tool access. Replace the token in any affected webhook sender.

Open **Workflows → Text pass-through → Create workflow → Run → Run workflow**. The result is **Hello, Pi!** No model is needed.
Use **Canvas** to arrange steps or **Steps** to edit without dragging. Ask Pi to create or run a workflow by name in chat.
A chat trigger runs on an explicit request, not on every message.

- **Pi agent** uses connected text as its prompt when you leave Instructions blank. Connect a text input, a text file,
  another agent’s reply, a chat message or a webhook body. One value goes through unchanged. With multiple values or
  explicit instructions, Pi sends instructions first, then values labelled by step ID. Images stay separate.
  Only give a webhook token to trusted senders: the request can become an agent prompt.
- While an agent works, its step says **Running**. Choose **Watch live** on the step or in **Runs** to open its session:
  the prompt it received, its thinking, tool calls and messages as they arrive. **Hide session** returns to the plain status.
  Finished steps keep **View session**. The session lives in Pi Durable and opens only for people with access to it.
- **Output** returns text or JSON. For example, use `/actions/0` to select the first action.
- **Share** manages access. Exported copies include prompts, model choices and saved defaults but no grants, history or webhook tokens.
  Put private values in the run form, not in saved defaults. Save drafts before closing the tab.
- Agent steps start with fresh history and inherit the execution session’s tools, permissions and working directory. They can run commands and change files. Review shared prompts and connected inputs before running them. Pi retains sessions, conversations and usage.
  Outside a session, a manual person run creates a private session; automatic runs reuse one provisioned at approval.
- Automatic runs require a person's approval, can incur model charges and turn off on every save. Schedules require Pi to be awake.
  Keep webhook tokens private, rotate a disclosed token, and use HTTPS or loopback. A delivery key deduplicates only while its receipt is retained.
