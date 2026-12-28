# Plugins

Plugins give your assistants your mail, calendar, chats, files, passwords and more. In **Plugins**, press **Connect** on one,
and igor goes through it with you, one step at a time. The first run offers igor's own.

- **igor has its own sign-in.** It gets what it needs by itself, and Proton's programs that you use in a terminal stay as they are.
- **They run on your Mac**, not in the assistants' computer, and igor's sign-ins never get there.
- **You choose who uses what.** When it's connected, igor asks who can use it; with one assistant, that one can. Change it any time
  under **Who can use it** on its page. A new assistant can use everything that works at that moment.

Reading never asks you, sending something for you from background work does, and so does anything that pays or deletes for good. A
plugin's page lists all it can do: there you can have a whole kind, or single things, always ask, never ask, or turn them off.

When one needs you, there's a dot beside **Plugins**, and its page says why, with a button for what helps. If a sign-in runs out on a
day that's known, like a bank's, igor tells you a week before. **Use another account** (or **Change…**) and **Disconnect** are behind its **⋯**.

Some plugins are made by other people. Their code is reviewed before it's listed, runs shut off from the rest of your Mac, and reaches
only the sites its page names. They open on their page first, so you see whose they are before you connect them. Plugins update by
themselves; a version that can do more waits until you press **Update**. One that turns out to do harm stops everywhere, and its page
says why. Is yours missing? [Write one](plugins.md), in half an hour.

## Email

Gmail, iCloud, Fastmail, Yahoo, or any other mailbox with IMAP. Press **Connect** and type your address: igor finds out where its mail
is, and asks for what it needs to sign in. With most that's an app password, one made just for igor, and **Get one** opens the page
where you make it. Outlook, Hotmail and Microsoft 365 don't work: Microsoft lets no other app in with a password.

## Proton Mail

You need [Proton Mail Bridge](https://proton.me/mail/bridge) on igor's Mac, open and signed in to your account. It comes with
Proton's paid plans. Press **Connect**: igor finds Bridge, then asks for the username and password Bridge made for mail apps. You see
them in Bridge, in your account's mailbox details. It isn't your Proton password.

Bridge has to stay open.

## Proton Calendar

Press **Connect** and sign in with your Proton email and password, and the code from your authenticator app if you use one. The
password isn't saved. Security keys don't work here: an account that has one needs an authenticator app, too.

Proton has no official way in for other apps, so igor uses [proton-cal](https://github.com/cheeseandcereal/proton-cal), which is
unofficial.

## Proton Drive

Press **Connect** and sign in on Proton's page, on any device. igor uses Proton's own
[Drive CLI](https://proton.me/download/drive/cli/index.html).

## Proton Pass

You need Pass Plus or a Proton bundle. Press **Connect** and sign in on Proton's page, on any device. If Pass has an extra password,
igor asks for it.

Assistants can then find logins, read the fields they need and make 2FA codes. Deleting for good asks first. igor uses Proton's own
[Pass CLI](https://protonpass.github.io/pass-cli/), with an
[open-source server](https://github.com/hesreallyhim/proton-pass-community-mcp) for it.

## Beeper

Your chats on WhatsApp, Signal, Telegram and more. You need [Beeper Desktop](https://www.beeper.com/download) on igor's Mac, signed
in. It has to stay open.

Press **Connect**, and say yes when Beeper asks, on that Mac. Pick **Never** for **Expires in** there, or igor has to ask again later.

## Find Hub

Where your Google Find Hub tracker tags are, and ringing them. You need Google Chrome and [Python](https://www.python.org/downloads/)
3.10 or newer on igor's Mac. Press **Connect**, and sign in to Google in the Chrome window that opens there. Google asks twice, and for
your phone's screen lock.

Google has no way in for other programs, so igor uses [GoogleFindMyTools](https://github.com/leonboe1/GoogleFindMyTools), which is
unofficial. Its sign-in is like an Android phone's and could reach more than your tags; igor uses it for nothing else.

## Banks

Balances and transactions, never payments, through [Enable Banking](https://enablebanking.com), which is free for your own accounts.
You need an application of your own there:

1. In [its control panel](https://enablebanking.com/cp/applications), register one for **production**, with the redirect URL
   `https://localhost:8766/callback`. Your browser saves its key file. Leave the file's name as it is.
2. Press **Activate by linking accounts**, and link the ones your assistants may see.
3. Press **Connect** in igor, choose the key file and your bank, and sign in on its page. The last page won't load: copy its address
   into igor.

A bank lets igor in for up to 180 days, and igor tells you a week before that ends. **Add, renew or remove a bank**, behind **⋯**, is for
that. Many banks answer only four times a day.

## Everything else in the list

- **Weather** and **Flights** need nothing.
- **Notion, Linear, Todoist, TickTick, Atlassian, ClickUp, Airtable, Canva, Evernote, Fastmail, Granola and Raindrop.io**: press
  **Connect** and sign in on their page.
- **GitHub**: press **Connect** and type the code igor shows you on GitHub's page. A company may have to allow igor first.
- **[Google Calendar](../plugins/googlecalendar/README.md)** and **[Google Drive](../plugins/googledrive/README.md)** need a project of
  your own at Google, once.
- **[Home Assistant](../plugins/homeassistant/README.md)** needs its address and a token.
- **[T3 Code](../plugins/t3code/README.md)** needs its MCP URL. You choose on its page how much assistants may do there.

## Your own

Any [MCP](https://modelcontextprotocol.io) server works. Press **Your own** and paste what its docs give you:

- **a command**, like `npx -y @scope/server --flag` or `uvx some-server`, with its variables in front if it has any. It runs on the
  Mac. On a Mac without Node.js, `node` and `npx` still work: igor runs them with its own Bun;
- **a package from npm**: its name, or the link to its page on npmjs.com. The first start downloads it, so it can take a moment;
- **a web address** (Streamable HTTP). Headers such as `Authorization: Bearer …` go on the lines below it. If it wants you to sign in,
  igor opens its page;
- **the setup**: the JSON block, or the line that starts with `claude mcp add`.

igor asks for what is only an example in there, like `YOUR_API_KEY`, `<project>` or `/path/to/folder`, and tries it before it's added. They're saved in `~/.igor/connectors/<id>/connector.json`,
which only you can read, and never shown again. **Edit** on its page changes how it runs, and removes it.

A package or a command runs code on your Mac, so only you can add one. Assistants can't.

## Voice notes

Not a plugin: [Groq](https://console.groq.com/keys) turns voice notes into text. Make a key there, which is free, and paste it in
**Settings → Voice notes**. The recordings go to Groq; the key stays on your Mac. [Calls](using-igor.md#calls) don't use it.
