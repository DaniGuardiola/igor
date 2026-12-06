# Connectors

Connectors give assistants your mail, calendar, chats, files, passwords and more. They run on your
Mac (not in the computer), each one only when an assistant needs it, and keep their settings in
`~/.igor/connectors/<id>/`. Their secrets never reach the computer.

Turn one on from **Connectors** in the web app, then choose which assistants may use it in each
assistant's settings. The connector's page always says what's missing, in plain words, with a
**Check again** once you've fixed it.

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
   GitHub and builds it on the Mac (needs git, from `xcode-select --install`).

Assistants can find logins, read the fields they need and make 2FA codes. Permanent deletes ask first.

## Beeper

Your chats on WhatsApp, Signal, Telegram, iMessage and more, through
[Beeper Desktop](https://www.beeper.com/download), which must be running.

1. In Beeper Desktop, go to Settings → Developers and turn on MCP.
2. Create an access token there and paste it into igor's Beeper connector.

The address defaults to `http://localhost:23373`; change it only if you changed it in Beeper.

## Banks

A read-only view of your bank accounts through [Enable Banking](https://enablebanking.com/):
balances and transactions, no payments. You need your own Enable Banking application. Linking a
bank, or re-linking it when its access ends (about every 180 days), can't be done from igor yet.

## Find Hub

Your Google Find Hub tracker tags (unofficial).

1. Make sure Python 3.10 or newer is installed (`brew install python`).
2. Press **Set up**. It downloads the open-source GoogleFindMyTools client and its Python packages
   into igor's connectors folder.

It also needs a Google sign-in, which can't be done from igor yet.

## Your own connectors

Any [MCP](https://modelcontextprotocol.io) server works. Press **Add connector** and give it either:

- **a command** that runs on the Mac (stdio), with arguments and environment variables, or
- **a URL** (Streamable HTTP), with headers such as `Authorization`.

Environment and header values are saved in `~/.igor/connectors/<id>/connector.json` (readable only
by you) and never sent back to the browser. **Test connection** checks it before you save.
A command connector runs code on your Mac, so only you can add one; assistants can't.

## Voice notes

Not a connector: voice notes are turned into text with
[Groq](https://console.groq.com/keys). Save a Groq API key, readable only by you:

```sh
printf '%s' 'YOUR_GROQ_KEY' > ~/.igor/secrets/groq-key && chmod 600 ~/.igor/secrets/groq-key
```
