/** what the browser shows when it's back from the page of a service the owner signs in to */
export function backPage(ok: boolean): Response {
  const [title, text] = ok ? ['That’s it here', 'You can close this and go back to igor.'] : ['This page is over', 'Go back to igor and open it again from there.']
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>igor</title><body style="font:16px system-ui;display:grid;place-content:center;height:90vh;text-align:center"><h1 style="font-size:20px;margin:0 0 8px">${title}</h1><p style="margin:0;opacity:.7">${text}</p>`,
    {
      status: ok ? 200 : 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        // its address had a sign-in in it
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    },
  )
}
