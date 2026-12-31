# igor on your phone

igor only answers on your Mac until you decide otherwise. There are two ways to reach your assistants from elsewhere, and
you can have both:

- **[Matrix](#matrix)**: chat with them in an app like Element or Beeper. Quick to set up.
- **[A web address](#a-web-address)**: all of igor, in [its app for Android](#4-the-app) or your phone's browser, with the assistants'
  computer. You need a domain on Cloudflare, and about fifteen minutes.

Either way your Mac has to be on and awake.

## Matrix

It's the same conversation as in igor, end-to-end encrypted. Each assistant has a Matrix account of its own, and writes to you at
yours.

1. In the assistant's settings, open **Matrix** and press **Connect Matrix**.
2. Enter your own Matrix ID, like `@sam:matrix.org`. Just `sam` means matrix.org, too. If you don't have one, get an app like [Element](https://element.io/download)
   and make an account in it.
3. Make an account for your assistant on matrix.org, or sign in to one you made for it. matrix.org takes only one account per email
   address: if yours is there, the assistant needs another address.
4. Accept the invite in your Matrix app.

Replies and reactions go both ways, as in any chat. Only the reactions you give in igor stay there, because igor can't react as you on
Matrix.

**Settings → Matrix** has all the accounts together, and your own ID. One that no assistant uses can be chosen on the **Matrix** page of
any of them.

Was the assistant's account used in an app like Element before? Then igor asks for its recovery key, the long code that app gave you.
Without it, igor makes new keys, and the account's old messages can't be read any more.

## A web address

A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) leads from an address of
yours to igor, and [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) asks everybody for a
sign-in before they get there. igor checks that sign-in itself, too, and lets nobody in from outside without it.

Below, put your own domain where it says `example.com`.

### 1. The tunnel

It has two names, both leading to igor. The second one is for the screen of the assistants' computer: an address of its own
keeps whatever runs in there from acting as igor.

```sh
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create igor
cloudflared tunnel route dns igor igor.example.com
cloudflared tunnel route dns igor igor-computer.example.com
```

Write this to `~/.cloudflared/config.yml`, with your own user name and the tunnel's ID, which `tunnel create` printed:

```yaml
tunnel: igor
credentials-file: /Users/YOU/.cloudflared/TUNNEL_ID.json
ingress:
  - hostname: igor.example.com
    service: http://127.0.0.1:7420
  - hostname: igor-computer.example.com
    service: http://127.0.0.1:7420
  - service: http_status:404
```

7420 is igor's usual port. **Settings → Web access** shows the one yours has.

Try it with `cloudflared tunnel run igor`. To keep it running,
[make it a service](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/as-a-service/macos/).

### 2. The sign-in

In Cloudflare Zero Trust, add a self-hosted Access application for both names, with a policy that allows only your email
address. Give it a **session duration** of a month, or you sign in again every day. Add **One-time PIN** as its login method, which sends a
code to your email and works everywhere.

Then switch on **HttpOnly** in its cookie settings. Without it, whatever runs in the assistants' computer could read your sign-in from
the computer's screen, and open igor with it. Was it off until now? Sign out at `https://igor.example.com/cdn-cgi/access/logout` once.

### 3. igor

In **Settings → Web access**, enter `igor.example.com` and press **Continue**. igor looks at the sign-in in front of it, and says
what's missing. Should it ask for the audience tag, that is the **Application Audience (AUD) Tag** of the application from step 2.


For the screen of the assistants' computer, press **More** and enter `igor-computer.example.com`.

The igor app on another Mac can open this address as well:
[an igor that runs somewhere else](using-igor.md#an-igor-that-runs-somewhere-else).

### 4. The app

On a phone with Android 10 or newer:

1. Download [igor.apk](https://github.com/DaniGuardiola/igor/releases/latest/download/igor.apk) on the phone and open it. Android asks
   whether your browser may install apps: allow it, this once.
2. In igor on your Mac, open **Settings → Phones**. In the app, press the symbol beside the address and point the phone at the code, or type
   the address.
3. Sign in on Cloudflare's page, with the code it sends to your email.

When you write your first message, the app asks to send you notifications. You can answer from them, and say yes or no to what needs your OK.
What they say comes from your Mac, encrypted for your phone. **Settings → This phone** can hide it.

In a chat, swipe a message to the right to answer it. Hold it to react, copy or share.

With [calls](using-igor.md#calls) turned on, the button at the end of the empty message box calls the assistant. The call goes on with the
screen off or another app in front, and a notification shows it, with a button to hang up. Answering a phone call ends it, and so does
swiping the app away. If the connection breaks, the phone tries to get back for 20 seconds.

The voice comes out of the speaker. Press the speaker in the call's bar to hold the phone to your ear instead, as on a phone call: the
screen is off while it's there. Press it again for the speaker. The phone remembers which one you use. **Hold to talk** goes with the
speaker only. With a headset, it's the headset, and the button isn't there.

When [an assistant calls you](using-igor.md#when-they-call-you), the phone rings like for any call, also when it's locked. A volume button makes it
quiet. To talk you unlock the phone first, because whoever is on the call can ask your assistant for things. What it's about is on the
locked screen, too, unless you turned off **Show what they say**. Android has a sound and a switch for each ringtone, under **Assistants that call**
in the app's notification settings. If the call doesn't take the whole screen, allow it in **Settings → This phone**.

For a newer version, download the app again and open it: you stay signed in. **Settings → This phone** says when there is one.

On an iPhone, or without the app, point the camera at the same code: igor opens in the browser. Added to the home screen, it looks like an app.

### A phone you lost

1. **Settings → Phones** has the phones with igor's app on them. Remove that one: it gets no more messages, and the app forgets igor the
   next time it asks for something.
2. Wait a minute, so that it can. Then open `https://igor.example.com/cdn-cgi/access/logout` in a browser where you're signed in. That ends
   all your sign-ins at Cloudflare, on that phone and everywhere else.

Who can read your email on that phone could still sign in again, so lock it or sign it out of your mail, too.

### Turning it off

Press **Turn off** in **Settings → Web access**. Then delete the Access application, and the tunnel with
`cloudflared tunnel delete igor`.
