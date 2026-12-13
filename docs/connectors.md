# Connectors

Connectors give your assistants your mail, calendar, chats, files and passwords. In **Connectors**, press **Connect** on one,
and igor goes through it with you, one step at a time. The first run offers the same.

- **igor has its own sign-in.** It gets what it needs by itself, and Proton's programs that you use in a terminal stay as they are.
- **They run on your Mac**, not in the assistants' computer, and igor's sign-ins never get there.
- **You choose who uses what.** A new assistant can use everything that works at that moment. For what you connect later, open
  the connector and switch your assistants on under **Who can use it**.

Reading never asks you, sending something for you from background work does, and so does anything that pays or deletes for good. A
connector's page lists all it can do: there you can have single things always ask, never ask, or turn them off.

When one stops working, its page says why, with a button for what helps. **Use another account** and **Disconnect** are there, too.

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

## Banks

Balances and transactions, never payments, through [Enable Banking](https://enablebanking.com), which is free for your own accounts.
You need an application of your own there:

1. In [its control panel](https://enablebanking.com/cp/applications), register one for **production**, with the redirect URL
   `https://localhost:8766/callback`. Your browser saves its key file. Leave the file's name as it is.
2. Press **Activate by linking accounts**, and link the ones your assistants may see.
3. Press **Connect** in igor, choose the key file and your bank, and sign in on its page. The last page won't load: copy its address
   into igor.

A bank lets igor in for up to 180 days. **Use another account** renews one, or adds another. Many banks answer only four times a day.

## Your own connectors

Any [MCP](https://modelcontextprotocol.io) server works. Press **Add connector** and give it one of:

- **a package from npm** (its name, or the link to its page on npmjs.com), which runs on the Mac. The first start downloads it, so it
  can take a moment;
- **a command** that runs on the Mac, with arguments and environment variables. On a Mac without Node.js, `node` and `npx` still
  work: igor runs them with its own Bun;
- **a web address** (Streamable HTTP), with headers such as `Authorization`.

**Test connection** tries it before you save. What you enter as variables and headers is saved in
`~/.igor/connectors/<id>/connector.json`, which only you can read, and never shown again.

A package or a command runs code on your Mac, so only you can add one. Assistants can't.

## Not ready yet

igor has a connector for Google Find Hub tracker tags, but no way to sign in to Google yet. It stays out of the list until there is.

## Voice notes

Not a connector: [Groq](https://console.groq.com/keys) turns voice notes into text. Make a key there, which is free, and paste it in
**Settings → Voice notes**. The recordings go to Groq; the key stays on your Mac.
