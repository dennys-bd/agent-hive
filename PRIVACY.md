# Privacy policy

[Português](PRIVACY.pt-BR.md)

Agent Hive runs on your machine. It has no account and no server of its own. It can send usage data to help its maintainer see where it is slow or fails. That is telemetry, and **it is off until you turn it on**.

## Who is responsible

Dennys Azevedo, who maintains Agent Hive. Write to `hive_privacy@proton.me`, an address used only for privacy.

## What is sent, and only after your yes

One record per event, from the list below. Nothing outside the list is sent: the code checks each event against it and drops the ones that do not fit.

Every event carries:

| Field | What it is |
|---|---|
| `distinct_id` | a random id of this installation, created when you first say yes |
| `uuid`, `timestamp` | the event's own random id and its time |
| `app_version`, `platform`, `arch`, `os_release` | the version of the Hive, and the system it runs on with its full version, which on a kernel you built is the name you gave it |
| `hive_session` | a random id, new each time the Hive starts and when you delete your id |
| `$geoip_disable` | always on: it asks for no location lookup |

An event may also carry `task`, `activity` and `agent_session`, codes made with a secret that never leaves your machine, so they say that two events are about the same task and not which one; `attempt`, how many times the stage ran; and `run_kind`, how the run started.

| Event | Fields | Why |
|---|---|---|
| `stage.ended` | `stage`, `duration_ms`, `waited_ms`, `outcome`, `agent`, `models`, `tokens`, `subagent_tokens`, `tool_count` | where stages are slow, costly or fail |
| `free_session.ended` | `duration_ms`, `agent`, `models`, `tokens`, `subagent_tokens` | how sessions outside a flow are used |
| `question.answered` | `kind`, `outcome`, `duration_ms` | how long agents wait for a person |
| `permission.answered` | `outcome`, `duration_ms` | how long agents wait for a person |
| `run.takeover` | `outcome`, `duration_ms` | how often a person takes over a run |
| `approval.granted` | `duration_ms` | how long an approval waits |
| `approval.rejected` | `duration_ms` | how often work goes back |
| `approval.extended` | `duration_ms` | whether approvals are given enough time |
| `approval.expired` | `duration_ms` | whether approvals are given enough time |
| `ci.ended` | `verdict`, `duration_ms` | how long CI holds a task, and whether it passes |
| `evaluate.ended` | `verdict`, `duration_ms` | whether evaluations pass or break |
| `run.spawn_failed` | `code` | why an agent does not start |
| `run.api_error` | `error`, `action`, `failure`, `wait_ms` | how the Hive copes with an agent's service failing |
| `pr.opened` | none | whether tasks reach a pull request |
| `pr.state` | `state`, `since_opened_ms`, `since_stage_started_ms` | whether pull requests are merged, and how soon |
| `memory.changed` | `action`, `kind`, `by`, `entries`, `used` | whether the workspace memory is kept up |
| `memory.recalled` | `kind`, `uses` | whether lessons are read |
| `hive.booted` | `duration_ms` | how long the Hive takes to open |

A stage's name goes only when it is one the Hive ships; any other goes as `custom`. A model goes only under its public name; any other goes as `other`. How long a pull request was open goes in whole hours. Even so, the times of your events could be compared with what GitHub shows of a public pull request, and point to it.

## What is never sent

Prompts, code, diffs, repository or branch names, file paths, issue titles and API tokens. Nor any other name you wrote, such as a workspace's or a command's, nor the number of a pull request.

## Where it goes

To PostHog, which stores it in the European Union on the maintainer's behalf. If you are outside the European Union, in Brazil for example, this is an international transfer. PostHog sees your IP address while the connection lasts, and is set not to store it. Events are kept for one year and then deleted. They are not sold, and not used for advertising.

The legal basis is your consent.

## How to see it, take it back and delete it

- **See it.** Settings › app › telemetry shows each event with the exact text that was sent. Your machine keeps 90 days, up to 10,000 events, in the file `telemetry.sqlite` of the Hive's folder (`~/.config/agent-hive`, unless you moved it): to export them, quit the Hive and copy that file. From a clone of the repository, `hive telemetry show` prints them all.
- **Take it back.** Turn the switch off in the same place. Sending stops at once, and events that had not left are deleted.
- **Delete it here.** "delete id and history…", in the same place, removes the id and the history from your machine.
- **Delete what was received.** Write to the address above with your installation id, which the same card shows. Copy it before you delete it: without it there is no way to tell which events are yours. You can also ask for a copy of them.

## Turning it off for good

Set `DO_NOT_TRACK=1` or `AGENT_HIVE_TELEMETRY_DISABLED=1` in the Hive's environment, and it never sends, whatever Settings says. It never sends in CI either, nor from a copy you built yourself. An app opened from the Dock or a desktop menu does not see variables set in a shell's startup file; with no yes from you, nothing is sent there either.

## Changes

If the list grows, your earlier yes no longer counts: the Hive stops sending until you say yes to the new list.
