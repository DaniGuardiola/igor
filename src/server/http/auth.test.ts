import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { updateSettings } from '../config'
import { createAccessVerifier } from './auth'

/** a team at Cloudflare: its keys where Access has them, and what it signs */
async function team() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const keys = [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }]
  const server = http.createServer((req, res) => void res.writeHead(req.url === '/cdn-cgi/access/certs' ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify({ keys })))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const sign = (o: { aud?: string; issuer?: string; ends?: string } = {}) =>
    new SignJWT({ email: 'sam@example.com' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(o.issuer ?? url)
      .setAudience(o.aud ?? 'igor')
      .setIssuedAt('1h ago')
      .setExpirationTime(o.ends ?? '5m from now')
      .sign(privateKey)
  return { url, sign, close: () => (server.closeAllConnections(), server.close()) }
}

test('the Access check goes by the settings, as they are now', async (t) => {
  const [one, two] = [await team(), await team()]
  t.after(() => (one.close(), two.close()))
  const { verify } = createAccessVerifier()
  const good = await one.sign()
  assert.equal(await verify(good), null, 'not set up: nobody gets in')
  updateSettings({ access: { teamDomain: one.url } })
  assert.equal(await verify(good), null, 'half set up, neither')

  updateSettings({ access: { teamDomain: `${one.url}/`, aud: 'igor' } })
  assert.equal(await verify(good), 'sam@example.com')
  assert.equal(await verify(good, 'view'), 'sam@example.com', 'one application for both')
  assert.equal(await verify(null), null)
  assert.equal(await verify(await one.sign({ ends: '1m ago' })), null)
  assert.equal(await verify(await one.sign({ issuer: two.url })), null)
  assert.equal(await verify(await one.sign({ aud: 'other' })), null)
  assert.equal(await verify(await two.sign({ issuer: one.url })), null, 'signed with keys of another team')

  updateSettings({ access: { viewAud: 'screen' } })
  const screen = await one.sign({ aud: 'screen' })
  assert.deepEqual([await verify(good), await verify(good, 'view'), await verify(screen), await verify(screen, 'view')], ['sam@example.com', null, null, 'sam@example.com'])

  updateSettings({ access: { teamDomain: two.url } })
  assert.equal(await verify(good), null)
  assert.equal(await verify(await two.sign()), 'sam@example.com')

  updateSettings({ access: { teamDomain: '', aud: '', viewAud: '' } })
  assert.equal(await verify(await two.sign()), null)
})
