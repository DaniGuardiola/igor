# T3 Code

The coding agents in [T3 Code](https://t3.codes): start threads, write to them, see how they do, and keep an eye on their pull requests.

1. In T3 Code: Settings, Sharing & access. Copy the **MCP URL**.
2. Press **Connect** in igor and paste it. The Mac igor runs on has to reach it. It has to be `https://` or `localhost`.
3. On T3 Code’s page, choose what igor may do. If it asks for a code, get one in the same place in T3 Code’s settings.

If T3 Code runs on the same Mac, `http://localhost:3773/mcp` works, too, unless its port was changed. To sign in from your phone, use the
address of T3 Connect.

**What you choose on T3 Code’s page is the limit.** An agent there runs commands on the computer T3 Code is on, or on a machine you linked
to it, not on the computer your assistants have. With **Read only**, assistants only look. With **Supervised**, they start threads, and each
still asks you in T3 Code before it runs a command or changes a file. With **Auto**, a thread’s own agent reviews what it does, goes on with
what’s routine and asks you about what’s risky. With **Full access**, threads do what they like, unless the project’s own default in T3 Code
is stricter. Assistants can’t say yes to those questions for you. They can’t start a thread in a freer mode than you chose, or write to one
that has it: to change it, press **Change…** here and sign in again. Adding, changing and deleting projects needs **Full access**, too.

Starting a thread, writing to one, stopping it or putting it away are only when you asked for it, or they ask first. They always ask before
they delete something. T3 Code’s own settings, themes and MCP servers are off limits.

T3 Code lets only its own threads open, review and merge pull requests, or work with issues. So assistants ask a thread to do that. They
can’t send files to a thread, either.

T3 Code doesn’t tell igor when a thread is done: ask your assistant to look again later. A sign-in ends after 30 days, and then igor asks
you to sign in again. To end it sooner, disconnect here, or revoke igor in Sharing & access.

The tools are the ones of T3 Code’s own server, from [its source](https://github.com/pingdotgg/t3code).
