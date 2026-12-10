# prompts

What the assistants are told. Plain markdown, read at runtime by the prompt builder
(`src/server/agents`). Keep them short: every word here goes out on every run.

| File | What it is | When the model has it |
|---|---|---|
| `base.md` | The system prompt template: how to talk, act, follow up, remember, use the computer | every run |
| `main-thread.md` | Rules for the main conversation (a reply to the owner is the message; other turns reach them only with `send_to_user`) | `{{thread_rules}}` in main-thread runs |
| `task-thread.md` | Rules for background runs (only `send_to_user` reaches the owner) | `{{thread_rules}}` in task-thread runs |
| `setup.md` | How a new assistant sets itself up by chatting (name, purpose, personality, picture, the owner's name) | after `main-thread.md` in `{{thread_rules}}`, only while the agent is a draft (`setup`) |
| `default-agent.md` | Role and personality written for a new agent when none is given; names no person (the base prompt introduces the owner) | becomes its `AGENTS.md` |

## Placeholders in `base.md`

Static text comes first and the slots after, so the prompt cache holds across runs. Each slot is
replaced as-is (no escaping); an empty slot becomes an empty string.

| Placeholder | Filled with |
|---|---|
| `{{agent_name}}` | the agent's name ("a new assistant without a name yet" for a draft that has none) |
| `{{agent_description}}` | its one-line description |
| `{{owner_name}}` | the owner's name from their profile, or "the user" before onboarding (also usable in the thread rules); never start a sentence with it |
| `{{workspace}}` | the agent's working folder in the computer, `/config/workspace/<slug>` |
| `{{agent_dir}}` | the agent's folder (`agents/<slug>`, same path on the Mac and in the computer) |
| `{{igor_home}}` | igor's home (memory index paths are relative to it) |
| `{{files_dir}}` | igor's files folder: what the owner should see or receive |
| `{{thread_rules}}` | `main-thread.md` or `task-thread.md` |
| `{{agent_instructions}}` | `agents/<slug>/AGENTS.md` |
| `{{user_profile}}` | the owner's name plus `shared/USER.md` ("No profile yet." before onboarding) |
| `{{memory_index}}` | one line per note (shared and the agent's own): path and title; not `archive/` |
| `{{team}}` | the other agents, one line each: name and description; "just you" when alone |
| `{{channel}}` | where the run started: "web", "Matrix", or the background source ("schedule", "watch", …) |
| `{{now}}` | current local time with weekday and zone, in the owner's timezone, e.g. "Sunday 6 December 2026, 09:12 (Europe/Paris)" |

## Writing style

Plain short sentences, outcome first, no capitals for emphasis, no "you must". Add a line only for a
failure you've seen; if a rule keeps failing, move it into a tool instead. Use they/them for the owner and
never tell the model it is igor: igor is the app, the assistant's identity is its own name. Tool names in the prompts
are igor's own (`send_to_user`, `recall`, `ask_agent`, `computer_request_human`) or the computer's (`browser`), and in
`setup.md` `update_profile`, `update_instructions`, `set_owner_profile`, `finish_setup`, `show_action`;
connector tools describe themselves.
