# Using igor

A short guide to living with your assistants: talking to them, what they do on their own, what
they check with you first, and what to do when something's off.

## Talking

Each assistant has one conversation. igor's window and your browser show all of it. If you
[connected a Matrix app](phone.md#matrix), what you write there is part of it too, and their answers reach
both, wherever you wrote from. Reminders, checks and questions they have for you reach your Matrix app as well.
Work they do without you (a check, a helper's errand) only reaches you when they have something to tell you. Send text, photos, files or a
voice note; voice notes become text before the assistant reads them (with a [Groq key](connectors.md#voice-notes)).

- **Write like you'd text a person.** "remind me to call the dentist", "what's on tomorrow",
  "find the boiler warranty". No commands needed.
- **Write again while they're working** and your message joins what they're doing.
- **A reaction is often the whole answer.** Say thanks and you'll get a 👍, not a paragraph. Yours count, too: 👍 or 👎 on the
  last thing they said is a yes or a no, and they go on from there. Any other they hear of the next time they're at work in the chat.
- **You see when they're busy.** Three dots mean they're at it. They won't send "on it" messages. To see how they get to an
  answer, switch on **Show the work** in Settings.
- **Answer one message, or react to it**: *Reply* and the smiley are beside it when the mouse is on it, next to *Copy*. On a phone
  they're there when you hold it. Your assistants do both, too. Press what a message answers to go there.
- **Files open in igor**: pictures, PDFs, tables, video and sound. Drop yours anywhere on the page.
- **Say it instead.** The round button sends what you said; the pencil puts the words in the box first.
- **⌘K finds what was said**, and everything with a name: todos, schedules, watches, errands, notes and files.

With a keyboard, start typing and it goes to the message box. ↑ in an empty one brings back what you said
last, and Esc stops what they're doing.

### Calls

You can talk with an assistant out loud, like on the phone. They know what's in the chat, and the chat knows afterwards what you said. But
what you say doesn't fill it: a call leaves one entry there, with what came of it. Open that to read all that was said.

It is off until you turn it on in **Settings → Calls**, because igor then downloads about 0.75 GB: what understands you and what speaks run
on your Mac. No speech service gets the sound, and none of it is kept. (On a phone or at your web address, it travels to your Mac the way
everything else there does, through your Cloudflare tunnel.) Your words go to Claude or ChatGPT as text, like a message you write. It
needs a Mac with Apple silicon, and for now it's in English only.

- **Call** with the button at the end of the empty message box, and hang up with the red one. You can go on to other pages, and write in
  the chat, during a call: that is answered in writing. **Show what was said**, in the call's bar, lets you read along. There is one call at
  a time: start one on another device, and it moves there.
- **Pause when you're done.** igor answers once you stop talking, and waits longer when your sentence isn't over. In a noisy room, choose
  **Hold to talk** in the call's bar.
- **Talk over them** and they're quiet. A "yeah" or "mhm" doesn't stop them.
- **They work while you talk.** Ask for something, and talk about something else: they tell you when it's done. What you need to read, like
  an address or a list, is in the chat. If you hang up first, what comes of it is a message there.
- **"Stop" makes them quiet.** What you asked for goes on, also when the call ends. To end that, say so: "stop looking for flights". Or press
  Stop in the chat.
- **Ask them to hang up** and they do: "let's end the call", or a goodbye.
- **It takes a few seconds**, longer than with a person. When something takes time they say what they're about to do first, and now and
  then that they're still at it.
- **What needs your OK is still a button.** They tell you, and you press it in the chat.
- **Whoever is in the room is heard, too**, and so is a TV. igor can't tell voices apart: mute, or hang up, when it isn't you two talking.
- **Headphones help** when your speakers are loud, or the microphone is far from you.

igor hangs up by itself after ten quiet minutes. **Turn off** in the same place deletes what it downloaded.

#### When they call you

An assistant can call you, too: when something can't wait until you read it, when it's easier to talk it through, or because you asked
("call me when the cake is done"). You see who it is and what it's about.

- **Your phone rings**, with [igor's app](phone.md) on it. Your Mac shows the call without a sound. Only when no phone rings for a while (it's off, say, or has no
  connection), igor comes to the front there and rings itself. A phone that's silenced counts: then nothing makes a sound.
- **Nobody there?** It rings for up to a minute. Then they write to you instead, and the chat says that they called. Decline, and they write, too.
- **Ringtones**: pick the usual one in **Settings → Calls**, or give an assistant its own in its settings, under **Ringtone**.
- **Don't want it?** Tell them so, like anything else ("don't call me", "never before nine"), and they remember it.

You can also ask from a terminal, and pipe something in. It is the same conversation:

```sh
igor ask "what's on tomorrow?"
igor ask juniper "did the plumber answer?"     # an assistant by name; otherwise it's your first one
git diff | igor ask "anything odd here?"
```

When they need your OK, they ask right there. `--json` is for scripts, and `igor help` has the rest.

## Background work

Reminders, watches and longer errands run on their own, out of the way. They only message you
when there's something worth saying: something done, something changed, or a decision for you.
A check that finds nothing says nothing. The button at the top of each conversation
("Background, later & todos") lists them, with what came of each: "Wrote to you", "Done", "Nothing to say", "Stopped".
It has a dot when one needs you. Open one to see what they wrote, how they got there and what they were asked; you can
stop it there while it goes, or try it again when it failed. An answer in a chat that failed has **Try again**, too.

It all goes on with igor's window closed, as long as your Mac is on and awake. While the app runs (its icon
is in the menu bar), a notification tells you when an assistant needs your OK or writes to you by itself.
macOS asks whether it may show them the first time there is one.

## What they do on their own, and what they ask

- **On their own:** looking things up, reading mail and chats, sorting and filing, drafting,
  using saved logins, adding todos and events to your calendar. Asking an assistant to message
  someone is your go-ahead to message them, in your voice, with what you asked to say.
- **They ask first** before paying for anything, deleting things for good, and sending anything
  on your behalf from background work. The question comes as a card in the conversation: answer
  with its buttons. A yes covers everything on the card. After 30 minutes without an answer it isn’t done,
  and **Try again** has it ask once more.
  **Never ask before …** stops that one question, for all assistants; you can turn it back on on the
  plugin's page.

You can change how careful each assistant is in their settings, under **Asks first**: when it matters
(the above), always, or never. Always means everything that changes something outside igor, whatever you said on a card.

## Reminders, watches and todos

Ask in plain words:

> remind me at 9 tomorrow to call the dentist
>
> every weekday at 8, tell me what in my inbox needs me
>
> email the plumber about Thursday and tell me what he says
>
> whenever the school writes, add the dates to my calendar

- A reminder at a time becomes a schedule; one without a time becomes a todo. A todo with a time tells you when it's due.
- A reminder nudges you once, and once more if you haven't said it's done. Ask if you want them to
  keep at it.
- "Tell me what he says" sets a watch on the reply. You hear about replies that change something,
  not a bare "ok".
- "Whenever…" sets a watch that goes on until you delete it.
- Everything an assistant is keeping track of is in the same panel, or just ask them ("what are you watching?").
  Open one under Later to pause it, run it now, delete it, or see what it did before. **Undo** brings a deleted one back.
- Under Todos you can also add, change and tick them off yourself.

## Memory

Assistants remember durable things: people, preferences, standing rules, how you like things.
They don't keep diaries.

- **What everyone knows about you** is in **Settings → You**: your name, timezone and "About you", which is
  `~/.igor/shared/USER.md`. There are shared notes, too, in `~/.igor/shared/memory/`, and each
  assistant has their own. igor starts out knowing nothing about you: only what you tell it.
- **See and edit the notes** under **Memory** in an assistant's settings. Search looks inside them, too, and + makes a
  new one. Or just say "remember that…", "forget…", or "that's wrong, it's…".
- **Nothing you or they write gets lost.** If an assistant changes a note, "About you" or their instructions while you're writing there, you see
  their text when you save, and choose **Keep both** or **Use mine**. **History** under a note has every earlier version.

## The computer

The assistants have their own Linux desktop with Chrome, signed in to whatever you sign in to there.
They use it for whatever no plugin covers: booking forms, shops, portals.

- When they hit something only you can do (a captcha, a code on your phone, a login), you get a
  link. Open it, do the bit, press **Done**, and they carry on. **Can't** tells them to find another way. To open it
  from your phone, set up [a web address](phone.md#a-web-address).
- On a phone, two fingers zoom the screen and move it around, and tapping twice goes in or back out. The two buttons in the
  corner type and paste.
- You can watch or use the computer any time from the Computer page: its screen, a terminal, its
  files (with the history of every change) and its health, where its updates are.
- The first start downloads 2.4 GB. If the computer couldn't start, the page says why, and **Try again** goes on from there.
- They're told never to buy, pay or send anything as you in the browser without your go-ahead for that
  exact thing, and ask for it with a card in the chat, unless **Asks first** says never. igor can't hold them to it there, like it does with plugins: what you sign in to in
  that browser, they can use.

## Assistants

Press **New assistant** and give them a name. A picture and what they're for are optional, and you can pick the provider
and model they think with. They say hello, and you take it from there: tell them how you'd like them to be, or ask them to draw their
own picture.

Their settings have their picture, name and what they're for on top, and a page each for the rest: their instructions (plain text
you can edit whenever you like), which provider and model they think with, when they ask first, the plugins they can use, their
[Matrix](phone.md#matrix) account, their memory, and what they see: word for word what they were given the last time they answered. A
choice counts at once. What you type waits for **Save**, or ⌘S.

Instructions and notes are files in `~/.igor/agents` and `~/.igor/shared`. They can be links to each other, but not to files elsewhere on
your Mac: igor leaves such a link alone, as the assistants' computer could have made it, and its log says so.

Drag them into the order you like, or press Alt with ↑ or ↓ on one.

Assistants can hand each other things: say one plans your week and another keeps the inboxes
tidy; they pass each other what's theirs, and what they find comes to you through whoever owns it.

## Claude and ChatGPT

Each assistant thinks with one of them. Connect one or both in **Settings → Providers**, and choose in an assistant's settings which
one they use. Connecting is one button: it opens their page, you sign in there, and igor notices.

On another device, with igor open at its [web address](phone.md#a-web-address), the page can't tell igor by itself. So you bring
something back:

- **Claude** shows a code. Copy it and paste it into igor.
- **ChatGPT** ends on a page that doesn't load. That's fine: copy its address and paste it into igor.

Claude also works with an API key instead of a plan. You then pay for what your assistants use.

**Change** lets you use another account or sign out. igor's sign-ins are its own, so the Claude and ChatGPT apps you use yourself stay
as they are. ChatGPT's is kept on your Mac, Claude's in the assistants' computer.

## An igor that runs somewhere else

igor can live on one Mac and have its window on another, for example on a Mac mini at home and on your laptop. The app on the
laptop is then only the window: assistants, conversations and the computer are where that igor runs.

1. Open the app on the laptop. The first time, press **Use an igor that runs somewhere else**. Later it is **Connect to
   Another igor…** in the igor menu, or **Settings**, where it says which igor **This window** shows.
2. Enter igor's address and press **Connect**:
   - Its [web address](phone.md#a-web-address), like `igor.example.com`. You sign in as you do on your phone, in the window.
   - Or, without one, over SSH: connect as in the README, under [A Mac without a screen](../README.md#ways-in), run `igor open` on
     the other Mac, and paste the link it prints within a minute. The window works while that SSH connection is open. (Not next to
     an igor that runs on the laptop itself: both want the same port.)

Notifications come to the laptop, too, while the app runs there. If the laptop has an igor of its own, that one keeps
running, and you can go back to it the same way.

The `igor` command is always about the Mac it runs on, so for the other igor use it there, over SSH. Only `igor open` opens the app with
whichever igor its window shows. And on a Mac that is only the window, the app updates while it is open.

## Backups

**Settings → Backups**: pick a folder that outlives this Mac, like iCloud Drive or another disk, and save the recovery key it shows
you somewhere else, for example in your password manager. From then on igor backs itself up every day, and keeps the last seven days
and four weeks. In a terminal it is `igor backup --to <folder>`, and `igor backup` makes one now.

A backup has your assistants, conversations, memory, files, settings and plugins with their sign-ins, and what the assistants made
in their computer. It doesn't have the apps and sign-ins in that computer: on another Mac you sign in to websites there again, and to
Claude and Matrix.

**Restoring:** on a new Mac, press **Restore from a backup** when igor opens the first time. Otherwise it is **Restore…** in Settings →
Backups, or `igor restore`. What igor had until then is moved to `~/.igor/before-restore`, where you can delete it once all is well. To
take a restore back, stop igor and move those folders and files to where they were.

Without igor, [age](https://age-encryption.org) opens a backup with the recovery key, dashes included:
`age -d igor-….tar.gz.age | tar -xz`.

## When something's off

- **Claude or ChatGPT is signed out:** connect it again in **Settings → Providers**, then write to your assistant again.
- **Its usage limit is reached:** the assistant works again when the limit resets. Until then nothing else answers for them, unless you
  choose the other provider in their settings.
- **A plugin doesn't work:** its page says why, with a button for what helps. Often an app is closed, like Proton Mail Bridge or
  Beeper. What each one needs is in [Plugins](connectors.md).
- **“Reconnecting…”:** igor can't be reached right now. What you see is from before, and it goes on by itself as soon as igor is back.
- **Nothing answers at all:** the menu bar icon, or `igor status` in a terminal, says what igor is doing.
  More in the README, under [Troubleshooting](../README.md#troubleshooting).
