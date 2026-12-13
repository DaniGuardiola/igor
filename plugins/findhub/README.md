# Find Hub

Shows where your Google Find Hub tracker tags are, and rings them.

Unofficial: Google has no way in for other programs, so this goes through
[GoogleFindMyTools](https://github.com/leonboe1/GoogleFindMyTools), which can stop working when Google changes something.

- It needs Python 3.10 or newer, and Google Chrome, on the Mac igor runs on.
- You sign in to Google there, in a Chrome window igor opens for it. Google asks twice, and for your phone's screen lock: the
  places of your tags are encrypted, and only that gives igor the key.
- The sign-in is like the one of an Android phone, so it could reach more of your Google account than your tags. igor uses it
  for nothing else. It stays on your Mac, in `~/.igor/connectors/findhub`, and goes when you disconnect Find Hub.

Connecting downloads GoogleFindMyTools from GitHub (GPL-3.0) at a fixed commit, and the Python packages in
`findhub-helper/requirements.txt` from PyPI, each under its own licence. Signing in gets the ChromeDriver that fits your Chrome
from Google.
