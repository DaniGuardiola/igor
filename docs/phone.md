# igor on your phone

igor only answers on your Mac until you decide otherwise. There are two ways to reach your assistants from elsewhere, and
you can have both:

- **[Matrix](#matrix)**: chat with them in an app like Element or Beeper. Quick to set up.
- **[A web address](#a-web-address)**: all of igor in your phone's browser, with the assistants' computer. You need a domain
  on Cloudflare, and about fifteen minutes.

Either way your Mac has to be on and awake.

## Matrix

It's the same conversation as in igor, end-to-end encrypted. Each assistant has a Matrix account of its own, and writes to you at
yours.

1. In **Settings → Matrix**, press **Add an account for an assistant**. The first run offers it, too.
2. Enter your own Matrix ID, like `@sam:matrix.org`. Just `sam` means matrix.org, too. If you don't have one, get an app like [Element](https://element.io/download)
   and make an account in it.
3. Make an account for your assistant on matrix.org, or sign in to one you made for it. matrix.org takes only one account per email
   address: if yours is there, the assistant needs another address.
4. In the assistant's settings, choose that account under **Matrix**, and save. (Your first assistant gets the one from the first run
   by itself.)
5. Accept the invite in your Matrix app.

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
address. Copy its **Application Audience (AUD) Tag**.

### 3. igor

In **Settings → Web access**, press **Set up**, and fill in:

| Field | For example |
|---|---|
| igor's address | `https://igor.example.com` |
| Access team domain | `my-team.cloudflareaccess.com` |
| Access audience tag | the tag from step 2 |
| Address for the computer's screen | `https://igor-computer.example.com` |

Save. igor checks them at once and says what's missing. Then open `https://igor.example.com` on your phone. Added to the home
screen, it looks like an app.

The igor app on another Mac can open this address as well:
[an igor that runs somewhere else](using-igor.md#an-igor-that-runs-somewhere-else).

### Turning it off

Press **Turn off** in **Settings → Web access**. Then delete the Access application, and the tunnel with
`cloudflared tunnel delete igor`.
