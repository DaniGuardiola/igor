// What a browser without the key gets instead of a bare "Unauthorized".
const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>igor</title>
<style>
:root{color-scheme:light dark;--bg:#faf9f7;--fg:#2b2a28;--muted:#6f6b64;--code:#efece7}
@media (prefers-color-scheme:dark){:root{--bg:#1c1b1a;--fg:#ecebe8;--muted:#a5a19a;--code:#2b2a28}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,sans-serif}
main{max-width:27rem;padding:24px}h1{font-size:20px;margin:0 0 .6em}p{margin:.6em 0;color:var(--muted)}
pre{margin:1em 0;padding:12px 14px;border-radius:10px;background:var(--code);color:var(--fg);font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-x:auto}
</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`

/** the page for a browser on this Mac that doesn't have the key yet, or for anyone else */
export function unauthorizedPage(local: boolean): Response {
  const html = local
    ? page(
        'Open igor with its key',
        '<p>igor only answers browsers that have its key. In Terminal, in the folder you installed igor in, run:</p><pre>pnpm open</pre><p>It opens igor here and this browser remembers the key.</p>',
      )
    : page('Not signed in', '<p>igor is private. From outside its Mac it is reached through a sign-in (Cloudflare Access), and this request came without one.</p>')
  return new Response(html, {
    status: 401,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  })
}
