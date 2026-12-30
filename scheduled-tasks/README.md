# Scheduled tasks

Prompts that run by themselves: once, or again and again. Where a task lives decides what a run is, as in Claude's and
Codex's scheduled tasks:

| The task lives in | Each run | Good for |
| --- | --- | --- |
| Global, a project | starts a new session there, which knows only the prompt | a morning summary, a weekly audit |
| a session | comes back to that chat, with everything it already knows | "check the deploy every 10 minutes until it's done" |

## Install

```sh
pi-roam plugin install npm:@nothumanwork/pi-roam-scheduled-tasks
```

## Use

- **Ask an agent:** "every weekday at 9, tell me what changed overnight", "check on this again in 20 minutes". In its
  own chat an agent schedules by itself. For a task in Global or a project it proposes one, which you review and make.
- **The Scheduled app** lists every task you can see, the next to run first. **New task** makes one in Global.
- **+ New → Scheduled task** in a project or a session makes one there.

A task's page has its switch, **Run now**, its last runs and its fields:

- **Schedule:** once, hourly, daily, weekdays, weekly, a cron expression, or only when you run it. **Ends after** is the
  last day it runs. **Max runs** stops it after that many.
- **Model** and **Folder:** the place's session defaults until you pick others. Not for a task in a session.
- **Use a new Git worktree:** each run works in its own copy of the folder at its current commit.
- **Archive runs with nothing to report:** the agent closes its session when nothing needs you.

## After each run

A line under the answer says what follows, whether the agent finished, failed or was stopped:

> Run 2 of 3 · Next run Tue, Dec 22, 2:29 AM

The count is there only for a task with **Max runs**. Runs you start by hand, runs skipped and runs that could not start
don't count. A limit counts from when you first set it; raise it to let a finished task go on. Pi writes the line, not the
agent, so a prompt needn't ask for it. The line keeps what was true when the run ended.

## Rules

- **Pi must be running and its computer awake.** A run missed for less than a week is caught up once when Pi is back,
  however many were missed, and the agent is told it is late. The Keep awake plugin stops idle sleep.
- **One run at a time.** A run due while the task's last one still works is skipped, and its page says so.
- **Never twice.** A run is recorded before it starts. If Pi stops at that moment, the run is shown as failed, not
  repeated.
- **Times keep their time zone:** 09:00 stays 09:00 when the clocks change. A new task takes your browser's zone; an
  agent's takes the computer's.
- **Whom it runs for:** the person who last changed the prompt, model, folder or worktree. Their access is checked at
  every run, and they are the Admin of the session it starts.
- **It runs unattended,** with the same tools as any agent in that place. Nobody is asked before a command.
- A repeating task an agent makes in its own chat ends after 30 days unless it was told otherwise.
- Worktrees stay on disk: `git worktree list` in the folder shows them, `git worktree remove` removes one.

Viewers read a task, Participants run it, Editors change it.

## For agents

The tools are `nothumanwork__scheduled__task__` `make`, `read`, `change` and `run_now`; find tasks with
`pi__things__workspace__things({ kind: "nothumanwork__scheduled__task" })` and remove one with
`pi__things__workspace__remove`. For "do this three times" give `maxRuns: 3`; don't have the prompt count. Reading a
session's answer from another one (`pi__agent_to_agent__messages__answer`) looks at the newest entry only: after a run
that is the line, so ask for `entries: 5`. Without Editor at a place, propose a task there with `pi__things__workspace__request`.
