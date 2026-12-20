# Agent Hive

**Design the flow once. Let the agents run it.**

Agent Hive orchestrates your coding agents through the stages you design, from spec to merged PR, and stops only where you said to. Claude Code, Codex and GitHub Copilot today.

Point the Hive at your tracker (a GitHub Project, your repository's issues, Jira, or tasks you create in the Hive) and it starts several agents in parallel, each on its own task in its own git worktree. Every task moves through the stages you define: spec, design, plan, build, run the tests, wait for CI, open the PR. A stage routes by its result, retries within the limits you set, and stops for your approval only where you kept a gate. When an agent has a question or needs a permission, the task turns yellow and you get a notification.

What the Hive does:

- **Runs several agents at once.** Any supported agent, picked per stage (Claude Code, Codex and GitHub Copilot today), each an interactive session in a terminal of the Hive's own. Open any of them, answer it, put it to sleep, wake it later.
- **Drives work through a flow.** Stages are the nodes of a flowchart, agent stages beside deterministic ones (your build and test commands, waiting for CI), with an approval gate where you want a human.
- **Turns a goal into tasks.** The decomposition stage designs a goal layer by layer and splits it into a reviewed tree of tasks with acceptance criteria and blockers, ready to become issues.
- **Keeps the review in your hands.** Approve or send feedback at a gate, comment on a diff line or a rendered design screen and the comment goes back to the agent that made it, review and merge the PR (a merge request on GitLab) without leaving the window.
- **Is a full workspace.** Files tree, an editor with language servers, diffs, PR pages, search, and terminals, all on the task's own worktree.
- **Watches your plan limits.** The green / yellow / red signal reads your agents' plan usage and your token budget, and decides whether the Hive starts new work, continues started work, or waits.
- **Learns your way of working.** Its own skills and agents (spec, plan, build, PR, decomposition, design, reviews) are templates you edit per workspace, and workers keep a shared memory of what they learned.

Runs locally on macOS, Linux and Windows: a daemon on localhost, your own agent CLIs and your own GitHub or GitLab login, no Hive server in between.

## How it works

```
source (GitHub Project, issues, Jira, the Hive's own tasks)
        │ poll
        ▼
  ┌────────────┐  spawn   ┌──────────────────────────────────────────────────────────────────────┐
  │ Agent Hive │ ───────▶ │ claude / codex / copilot (a pty of the Hive, in the task's worktree) │
  │ (Electron) │ ◀─────── │   hooks + MCP tools → the Hive                                       │
  └────────────┘  status  └──────────────────────────────────────────────────────────────────────┘
        │ SSE
        ▼
   window (the flow, the activities, the review)
```

1. The Hive polls each source and turns every item into a task, sitting in the stage that cites that source column in its `from`. A free worker goes to the stopped task in the latest stage of the flow, ties broken by the Hive's own order (drag a task to change it).
2. Each worker is an interactive agent CLI (`claude`, `codex` or `copilot`: the stage's `agent`, else `defaultAgent`) started in the task's own worktree, `.hive/worktrees/<slug>` inside the workspace, in a pty of the Hive. It gets the stage's `prompt`, the Hive's hooks and the Hive's own skills and agents (`/hive:spec`, `/hive:plan`, `/hive:build`, `/hive:pr`, `/hive:decomposition`).
3. Tasks follow the hooks: green (working), yellow (waiting for you: permission, question, idle), blue (`gh pr create` detected). The source's item gets its source's `onStart` actions when the run starts.
4. A `Stop` ends the run: the item gets the source's `onFinish` actions and the task advances to the next stage, or leaves the flow after the last one.

## Install

Download the file for your platform from the repository's [Releases](../../releases) page:

| Platform | File |
|---|---|
| Windows (x64) | `agent-hive-setup-<version>-x64.exe` |
| macOS, Apple silicon | `agent-hive-<version>-arm64.dmg` |
| macOS, Intel | `agent-hive-<version>-x64.dmg` |
| Linux (x64) | `agent-hive-<version>-x64.AppImage` |

The builds are not code-signed yet, so each system asks once before the first launch:

- **macOS**: open the `.dmg`, drag Agent Hive to Applications and open it. macOS refuses it the first time; go to System Settings › Privacy & Security, click **Open Anyway** next to the message about Agent Hive and confirm.
- **Windows**: run the installer. When SmartScreen says it protected your PC, click **More info**, then **Run anyway**. It installs for your user only, with no admin rights.
- **Linux**: make the AppImage executable and run it: `chmod +x agent-hive-<version>-x64.AppImage && ./agent-hive-<version>-x64.AppImage`. It needs FUSE 2: `sudo apt install libfuse2` (`libfuse2t64` on Ubuntu 24.04 and later). Each update replaces the AppImage with one named for the new version, so a shortcut to the old file name needs updating.

`git` is required. An agent (`claude`, `codex`…) and the `gh` or `glab` CLI are yours to install; the Hive does not install them.

## Usage

Open Agent Hive (from Applications on macOS, the Start menu on Windows, or the AppImage on Linux). The first launch writes a starting flow and walks you through the first-use tour: it checks which agents and tools this machine has, adds your first workspace (a git repository the agents work in) and your first source.

Closing the window does not stop anything: the Hive keeps polling and the agents keep running, and on macOS it stays in the menu bar, where its icon shows the signal in force and its menu lists the running workers, **Show Hive**, **Restart** and **Quit**. Settings › app chooses whether closing the window quits instead. The Hive keeps its own files in `${XDG_CONFIG_HOME:-~/.config}/agent-hive/`; only the agents' worktrees live in your repository, under `.hive/worktrees/`, kept out of git.

Each workspace in Settings › workspaces has a name, a folder and a worktree setup (`COPY`, `RUN` and `LOAD` lines run once in each new worktree). It also has an environment, whose variables reach everything the Hive runs there. Run commands are defined once, in the `commands` section of the same page, with the workspaces they are enabled in, an optional timeout (`30s`, `10m`, `1h`) and their own variables.

The **Tasks** tab shows the flow, one stage beside the next, with the workers count (`workers 2/4`), the green / yellow / red signal and a chip per running task. Click a task to see its question or PR link, worktree and branch. Use the terminal button to open the worker's session and answer it, **stop** to end the worker and keep its worktree, and **delete activity** in the task's menu to remove the worktree and branch (git's own refusals are shown, with `force` as the way through).

**shut down when done** (it asks first, listing what it will wait for) lets the tasks in flight finish while no new one starts, closes a worker that waits for you longer than Settings › execution's window, then shuts the computer down once no worker is left. Pressing it again lists what it still waits for and lets you cancel it; restarting the Hive disarms it. On macOS the first shutdown asks for the Automation permission.

Any file you open from the files view, a terminal path (`src/a.ts:42`), a result file or a diff goes to the **editor pane**, a Monaco editor with syntax highlighting. `⌘S` saves, and a file an agent changed meanwhile shows `changed on disk` instead of being overwritten. It opens UTF-8 text files up to 1 MB.

The **files** view lists the activity's worktree as a tree and works like VS Code's explorer; keys in Settings › shortcuts. Right-click for `new file`, `new folder`, `open changes`, `open in the integrated terminal`, `reveal in Finder`, `cut`, `copy`, `paste`, `copy path`, `copy relative path`, `rename` and `delete`. Delete asks first and moves the items to the system trash.

Right-click a task and turn **start on its own** off: the Hive never starts it, deletes its activity or sends it a stage prompt by itself. Its `open session` button then starts it in one step, asking for the base, the agent or shell and the session to resume. Turn it back on to hand the task back to the orchestrator.

Tasks are ordered inside the Hive: drag one onto another task of its stage to reorder; the order survives polls and restarts and the source is never written. When the source's own order differs, the stage header offers `reset to source order`.

The `green` / `yellow` / `red` toggle sets the manual signal; usage rules can only make it stricter. What each signal lets the Hive do on its own is the `signals` table in Settings › rules. No signal stops a running worker: it finishes its stage, and the signal decides the next step.

## Configuration

Everything is set in Settings (Cmd+, or the menu bar icon), which writes `hive.config.json` in the Hive's home (`${XDG_CONFIG_HOME:-~/.config}/agent-hive/`).

## Privacy

The Hive sends nothing about your use unless you say yes, in the first-use tour or in Settings › app › telemetry. With a yes, an official build sends a closed list of events, such as how long a stage took and how it ended, straight to PostHog in the European Union: never prompts, code, names or paths. You can see each event there exactly as it was sent; from a clone, `hive telemetry show` prints them. The [privacy policy](PRIVACY.md) ([português](PRIVACY.pt-BR.md)) lists every field and how to have your data deleted.

## Contributing

To run the Hive from a clone you need Node 24 and pnpm:

```sh
git clone <this repository's URL> && cd agent-hive
pnpm install
pnpm start                       # builds, then goes through bin/hive.js: starts the daemon if none answers, opens the window
```

From a clone the Hive is driven by the `hive` command (`bin/hive.js`): `hive` starts the daemon and opens the window, `hive stop` ends the Hive and its workers, and `hive login` connects a GitHub account from the terminal. The packaged app needs none of these.

```sh
pnpm test                        # in parallel: lint, tsc -p src/ui, tsc + vite build + node --test, vitest
HIVE_PORT=$(cat ~/.config/agent-hive/hive.port) pnpm dev   # Vite dev server with HMR for src/ui; proxies the API to the running Hive
pnpm build                       # tsc, tsc -p src/ui (type-checks the React side; vite build only transpiles), then vite build
hive stop                        # POST /stop on the daemon, waits until the daemon no longer answers
node dist/src/main.js            # the Electron viewer, attached (debugging); starts the daemon if none answers
node dist/src/run.js             # the daemon in the foreground, on the port it prints (also in `<home>/hive.port`) (pnpm run:headless); Ctrl-C stops it; the dashboard opens only in the viewer: a plain browser has no cookie with the daemon's secret (#467)
```

`HIVE_HOME` moves the whole home elsewhere, in place of `${XDG_CONFIG_HOME:-~/.config}/agent-hive` (an empty or relative value is invalid and counts as unset, like `XDG_CONFIG_HOME`): a test Hive runs beside the installed one with `HIVE_HOME=$PWD/.hive/test-home pnpm run:headless` (or `pnpm start`, which also gives the test window its own `userData`); each home's daemon binds a free port of its own. `.hive/` is already excluded from git. The two must not work the same task in the same repo at once — they share the `.hive/worktrees/<slug>` name, derived from the task's slug.

`pnpm run:test-hive` does that for you with a ready-made home (HIVE-6). It stops a test Hive still running in `<worktree>/.hive/test-home`, copies the committed fixture there (`test/fixtures/test-home/`: the five stages of a real Hive, about 15 local `TEST-n` tasks over them, the worktree as the workspace), deletes `hive.log`, and opens the window. A login (`credentials.json`) and the window's `userData` (`electron/`) are kept. The test Hive binds a free port of its own (its home's `hive.port`) and starts with no free worker (`maxConcurrent: 0`): raise it in Settings to let workers run, until the next `run:test-hive`. Its GitHub source is a sandbox Project that `HIVE_TEST_BOARD_OWNER=<user or org> pnpm seed:test-board` creates once, idempotently: the private repo `<owner>/hive-test-board`, the Project `Hive test board` with the `Status` options `Backlog`, `Ready`, `In progress`, `In review` and `Done`, and three fake issues in each. `gh` must be logged in with the `project` scope. The seed prints the Project number. Then run the Hive with both variables: `HIVE_TEST_BOARD_OWNER=<owner> HIVE_TEST_BOARD_NUMBER=<n> pnpm run:test-hive`.

Architecture: `src/orchestrator.ts` is a pure reducer (state + event → new state + effects); `src/server.ts` receives the hooks, runs the reducer and executes the effects; `src/sources/*` are the adapters; `src/ui/` is a Vite + React + shadcn/ui client of the same API (`src/ui/lib/*`, `i18n.ts` and `highlight.ts` are framework-free and tested with `node:test`; components with logic have Vitest + Testing Library tests under `test/ui/`). Next steps live in the GitHub issues.

## Known limitations

- A Hive restart does not keep the workers' live runs: it ends them, and each task stays in its stage and runs again when a worker is free. Terminals are kept asleep and wake as the same terminal.
- The Hive cannot focus an open session terminal again; close it and open it again.
- A reopened session runs with the same `agentArgs` as the workers (permission mode included) and without the Hive's hooks: what it does is not counted against the budget or the usage rules, and a PR it opens is not detected. Closing the terminal tab without leaving the agent skips the exit trailer; the next poll notices the process is gone and frees the task.
- The daemon listens on `127.0.0.1`, rejects other `Host` values, and refuses every request without the per-boot secret of `<home>/hive.secret` (#467). A process running as your own user can read that file, the workers' environment and the daemon's memory: the secret keeps other accounts and other programs out, not your own.
- Switching sources with live workers keeps those workers bound to the old ids until they exit.

## License

The Hive is licensed under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2). You may use, copy, modify and redistribute it, keeping the license and copyright notices, for any purpose other than a Competing Use: making it available to others in a commercial product or service that substitutes for the Hive or for another product or service the licensor already offers using it, or that offers the same or substantially similar functionality. Each version becomes available under the Apache License 2.0 two years after its release.

Files ported from other projects keep their own licences; `assets/plugin/CREDITS.md` lists them.

Contributions are accepted under the [Contributor License Agreement](CLA.md), signed once on your first pull request.
