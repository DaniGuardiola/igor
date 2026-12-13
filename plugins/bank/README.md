# Banks

Balances and transactions of your bank accounts, in about 30 European countries, through [Enable Banking](https://enablebanking.com).
It can only look: there is no code in it that pays or moves money.

Enable Banking is free for your own accounts. You register an application of your own there:

1. In [its control panel](https://enablebanking.com/cp/applications), add an application for **production**. Its redirect URL is
   `https://localhost:8766/callback`. Your browser saves a key file, whose name is the application's ID: keep it as it is.
2. Press **Activate by linking accounts** there, and link the ones igor may see.
3. Connect Banks in igor: choose the key file, then your bank, and sign in on its page. The last page won't load, because nothing
   runs at that address. Paste the address into igor.

A bank lets igor in for up to 180 days. igor says it a week before that ends; **Add, renew or remove a bank** on
its page renews it. Many banks answer four times a day per account.

The key and the banks' sessions stay in this plugin's own folder on your Mac. It only talks to `api.enablebanking.com`. Disconnecting
ends the sessions.
