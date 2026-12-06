# Using igor

A short guide to living with your assistants: talking to them, what they do on their own, what
they check with you first, and what to do when something's off.

## Talking

Each assistant has one conversation: in the web app, and in your Matrix app if you
[connected one](../README.md#matrix-optional) (same conversation, either place). Send text, photos,
files or a voice note; voice notes become text before the assistant reads them (with a
[Groq key](connectors.md#voice-notes)).

- **Write like you'd text a person.** "remind me to call the dentist", "what's on tomorrow",
  "find the boiler warranty". No commands needed.
- **Write again while it's working** and your message joins what it's doing.
- **A reaction is often the whole answer.** Say thanks and you'll get a 👍, not a paragraph.
- **You see when it's busy.** A line shows what it's doing. It won't send "on it" messages.

## Background work

Reminders, watches and longer errands run on their own, out of the way. They only message you
when there's something worth saying: something done, something changed, or a decision for you.
A check that finds nothing says nothing. On the web, the button at the top of each conversation
("Background, later & todos") lists these runs; open one to see exactly what happened.

## What they do on their own, and what they ask

- **On their own:** looking things up, reading mail and chats, sorting and filing, drafting,
  using saved logins, adding todos and events to your calendar. Asking an assistant to message
  someone is your go-ahead to message them, in your voice, with what you asked to say.
- **They ask first** before paying for anything, deleting things for good, and sending anything
  on your behalf from background work. The question comes as a card in the conversation: answer
  with its buttons. A yes covers everything on the card. No answer in 30 minutes counts as no.

You can change how careful each assistant is in its settings, under "Asking before acting": ask when
it matters (the above), always ask first, or never ask.

## Reminders, watches and todos

Ask in plain words:

> remind me at 9 tomorrow to call the dentist
>
> every weekday at 8, tell me what in my inbox needs me
>
> email the plumber about Thursday and tell me what he says

- A reminder at a time becomes a schedule; one without a time becomes a todo.
- A reminder nudges you once, and once more if you haven't said it's done. Ask if you want it to
  keep at it.
- "Tell me what he says" sets a watch on the reply. You hear about replies that change something,
  not a bare "ok".
- See and cancel everything an assistant is keeping track of in the same panel (Later and Todos), or
  just ask it ("what are you watching?").

## Memory

Assistants remember durable things: people, preferences, standing rules, how you like things.
They don't keep diaries.

- **What everyone knows about you** is your profile (Settings > You: your name, timezone and "about
  you", which is `~/.igor/shared/USER.md`), plus shared notes in `~/.igor/shared/memory/`. Each
  assistant also has its own notes. igor starts out knowing nothing about you: only what you tell it.
- **See and edit it all** under Memory in an assistant's settings. Or just say "remember that…", "forget…", or
  "that's wrong, it's…".

## The computer

The assistants have their own Linux desktop with Chrome, signed in to whatever you sign in to there.
They use it for whatever no connector covers: booking forms, shops, portals.

- When they hit something only you can do (a captcha, a code on your phone, a login), you get a
  link. Open it, do the bit, press Done, and they carry on. (Like the screen below, this needs remote
  access.)
- You can watch or use the computer any time from the Computer page: its screen, a terminal, its
  files (with the history of every change) and its health. The screen needs
  [remote access](../README.md#use-it-from-your-phone-optional) set up.
- They never buy, pay or send anything as you in the browser without your go-ahead for that
  exact thing.

## Assistants

Press **New assistant**, pick its brain (Claude or ChatGPT), and chat it into shape: it settles its
name, purpose and picture with you. Rather fill in a form? The profile panel next to the chat has
everything. Its role and personality are plain text you can edit whenever you like, and its settings
say which connectors it can use.

Assistants can hand each other things: say one plans your week and another keeps the inboxes
tidy; they pass each other what's theirs, and what they find comes to you through whoever owns it.

## When something's off

- **An assistant says its brain is unavailable:** it's signed out or out of quota. It pauses and
  tells you once; it picks up again on its own when the brain is back. Both brains sign in
  inside the computer: sign Claude or ChatGPT in again from Settings.
- **A connector isn't ready:** the connectors page says why in plain words (often "Proton Mail
  Bridge isn't running" or "Beeper Desktop is closed"). Setup for each one is in
  [connectors.md](connectors.md).
- **Nothing answers at all:**

  ```sh
  node --import tsx scripts/service.ts status
  tail -n 100 ~/.igor/logs/server.log
  node --import tsx scripts/service.ts restart
  ```
