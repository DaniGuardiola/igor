# Connectors

Connectors give assistants your mail, calendar, chats, files, passwords and more. They run on your
Mac (not in the computer), each one only when an assistant needs it, and keep their settings in
`~/.igor/connectors/<id>/`. Their secrets never reach the computer.

They're off until you turn them on in **Connectors**. One marked **Found**
has its app installed and signed in: turning it on is all it takes. Any other says what's missing once
it's on, in plain words, with a **Check again** for when you've fixed it. Which assistants may use each
one is in the assistant's settings.

What an assistant may do with each tool is set per tool: reading never asks, sending on your behalf
from background work asks first, paying and deleting for good always ask.

## Proton Mail

Uses [Proton Mail Bridge](https://proton.me/mail/bridge), which must be running on the Mac. Proton
includes Bridge in its paid plans.

1. Install Bridge and sign in to your Proton account in it.
2. In Bridge, open your account to see its IMAP/SMTP login.
3. Export Bridge's certificate (Settings → Advanced → Export TLS certificates).
4. In igor's Proton Mail connector, fill in the address (`127.0.0.1`), the Bridge username and password
   (the Bridge password, not your Proton password), and the text of `cert.pem`. Bridge signs its own
   certificate, so igor can't connect without it. Ports default to 1143 (IMAP) and 1025 (SMTP).

## Proton Calendar

Uses [proton-cal](https://github.com/cheeseandcereal/proton-cal), an unofficial CLI.

1. Put the `proton-cal` program in `~/.local/bin` (or set its path in the connector).
2. Run `proton-cal login` in Terminal once.

## Proton Drive

Uses Proton's [Drive CLI](https://proton.me/download/drive/cli/index.html).

1. Put the `proton-drive` program in `~/.local/bin` (or set its path in the connector).
2. Run `proton-drive auth login` in Terminal once.

## Proton Pass

Uses Proton's [Pass CLI](https://protonpass.github.io/pass-cli/).

1. Install `pass-cli` (in `~/.local/bin` or anywhere on your PATH).
2. Run `pass-cli login` in Terminal once.
3. Press **Set up** on the connector page. It downloads an open-source Proton Pass MCP server from
   GitHub and builds it on the Mac.

Assistants can find logins, read the fields they need and make 2FA codes. Permanent deletes ask first.

## Beeper

Your chats on WhatsApp, Signal, Telegram, iMessage and more, through
[Beeper Desktop](https://www.beeper.com/download), which must be running.

Press **Connect** on the connector page, and allow igor when Beeper asks. That's all.

To take the access back, go to Settings → Integrations in Beeper Desktop and press **Revoke** next to igor. A token for igor
can also be made by hand there, with the **+** next to Approved connections.

The address defaults to `http://localhost:23373`; change it only if you changed it in Beeper.

## Your own connectors

Any [MCP](https://modelcontextprotocol.io) server works. Press **Add connector** and give it one of:

- **an npm package** (its name, or the link to its page on npmjs.com), which runs on the Mac. The first
  start downloads it, so it can take a moment;
- **a command** that runs on the Mac (stdio), with arguments and environment variables. Your own
  programs are found in the usual places. On a Mac without Node.js, `node` and `npx` still work: igor runs them
  with its own Bun;
- **a URL** (Streamable HTTP), with headers such as `Authorization`.

Environment and header values are saved in `~/.igor/connectors/<id>/connector.json` (readable only
by you) and never sent back to the browser. **Test connection** checks it before you save.
A package or a command runs code on your Mac, so only you can add one; assistants can't.

## Not ready yet

igor has connectors for your banks (read-only, through [Enable Banking](https://enablebanking.com/)) and for
Google Find Hub tracker tags, but no way to link a bank or sign in to Google yet. They stay out of the
list until there is.

## Voice notes

Not a connector: voice notes are turned into text with
[Groq](https://console.groq.com/keys). Make a key there, which is free, and paste it in **Settings → Voice notes**. The
recordings go to Groq; the key stays in `secrets/groq-key` in igor's folder.
