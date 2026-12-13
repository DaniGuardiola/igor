# Email

Reads, sends and files the mail of any mailbox that has IMAP and SMTP: Gmail, iCloud, Fastmail, Yahoo, AOL, or one at your own domain.

- igor asks for your address and finds the servers itself. For the services it knows it asks for an app password, a password made just for igor, and links to the page that makes one. Gmail needs 2-Step Verification for that. Elsewhere it's the password other mail apps use.
- Address, password and servers stay on your Mac. igor talks to your mail service directly, and only over TLS.
- To find the servers of a domain it doesn't know, igor asks that domain, and [Thunderbird's list of mail services](https://github.com/thunderbird/autoconfig), which gets the domain but not your address.
- Outlook, Hotmail and Microsoft 365 don't work: Microsoft doesn't let other apps in with a password. For Proton use the Proton Mail plugin.

Disconnecting makes igor forget the password. Delete the app password at your mail service, too.

It downloads nothing.
