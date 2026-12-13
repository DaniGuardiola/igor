import test from 'node:test'
import assert from 'node:assert/strict'
import { actionLines, approvalText, formattedMessage, joinUrl, mapInbound, outboundFiles, outboundText, parseApprovalAnswer, sanitizeName, stripReplyFallback } from './content'

const OWNER = '@owner:example.org'
const msg = (content: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  event_id: '$e1',
  type: 'm.room.message',
  sender: OWNER,
  content,
  ...extra,
})

test('markdown renders to Matrix HTML with GFM and without raw HTML', () => {
  const m = formattedMessage('**bold** and `code`\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n~~gone~~ <script>alert(1)</script> [x](javascript:alert(1))')
  assert.equal(m.format, 'org.matrix.custom.html')
  assert.match(m.formatted_body, /<strong>bold<\/strong>/)
  assert.match(m.formatted_body, /<code>code<\/code>/)
  assert.match(m.formatted_body, /<ul>\n<li>a<\/li>/)
  assert.match(m.formatted_body, /<table>/)
  assert.match(m.formatted_body, /<del>gone<\/del>/)
  assert.doesNotMatch(m.formatted_body, /<script>/)
  assert.doesNotMatch(m.formatted_body, /href="javascript:/)
  assert.ok(m.body.startsWith('**bold**'))
})

test('plain text from the owner becomes a text message', () => {
  assert.deepEqual(mapInbound(msg({ msgtype: 'm.text', body: '  hello  ' }), OWNER), { kind: 'text', text: 'hello' })
})

test('messages from anyone but the owner are ignored', () => {
  assert.deepEqual(mapInbound(msg({ msgtype: 'm.text', body: 'hi' }, { sender: '@bot:matrix.org' }), OWNER), { kind: 'ignore' })
})

test('edits, empty bodies, locations and state events are ignored', () => {
  assert.equal(mapInbound(msg({ msgtype: 'm.text', body: '* fixed', 'm.relates_to': { rel_type: 'm.replace', event_id: '$x' } }), OWNER).kind, 'ignore')
  assert.equal(mapInbound(msg({ msgtype: 'm.text', body: '   ' }), OWNER).kind, 'ignore')
  assert.equal(mapInbound(msg({ msgtype: 'm.location', body: 'geo' }), OWNER).kind, 'ignore')
  assert.equal(mapInbound({ ...msg({}), type: 'm.room.member' }, OWNER).kind, 'ignore')
})

test('replies: the legacy fallback is told apart from what was said', () => {
  const r = mapInbound(msg({ msgtype: 'm.text', body: '> <@bot:matrix.org> Want me to book it?\n> It is $40\n\nyes please', 'm.relates_to': { 'm.in_reply_to': { event_id: '$q' } } }), OWNER)
  assert.deepEqual(r, { kind: 'text', text: 'yes please', replyTo: '$q', quoted: 'Want me to book it?\nIt is $40' })
  assert.deepEqual(stripReplyFallback('no quote here'), { text: 'no quote here', quoted: null })
})

test('a reply to an approval with a legacy fallback still reads as a yes', () => {
  const body = `> <@bot:matrix.org> ✋ **Needs your OK:** Send an email to Ana\n>\n> > To: ana@x.com\n>\n> ✅ yes · ❌ no\n\nyes`
  const r = mapInbound(msg({ msgtype: 'm.text', body, 'm.relates_to': { 'm.in_reply_to': { event_id: '$ap' } } }), OWNER)
  assert.equal(r.kind, 'text')
  if (r.kind !== 'text') return
  assert.equal(r.replyTo, '$ap')
  assert.equal(parseApprovalAnswer(r.text), true)
})

test('replies without a fallback (new clients) keep their text and target', () => {
  const r = mapInbound(msg({ msgtype: 'm.text', body: 'ok', 'm.relates_to': { 'm.in_reply_to': { event_id: '$q' } } }), OWNER)
  assert.deepEqual(r, { kind: 'text', text: 'ok', replyTo: '$q' })
})

test('a message in a thread answers nothing, unless it says so', () => {
  const inThread = { rel_type: 'm.thread', event_id: '$root', 'm.in_reply_to': { event_id: '$q' } }
  const said = (is_falling_back: boolean) => mapInbound(msg({ msgtype: 'm.text', body: 'ok', 'm.relates_to': { ...inThread, is_falling_back } }), OWNER)
  assert.deepEqual(said(true), { kind: 'text', text: 'ok' })
  assert.deepEqual(said(false), { kind: 'text', text: 'ok', replyTo: '$q' })
})

test('pictures, files and voice notes answer a message, too', () => {
  const relates = { 'm.relates_to': { 'm.in_reply_to': { event_id: '$q' } } }
  for (const msgtype of ['m.image', 'm.file', 'm.audio']) {
    const r = mapInbound(msg({ msgtype, body: 'x', url: 'mxc://s/x', ...relates }), OWNER)
    assert.equal(r.kind === 'media' && r.replyTo, '$q', msgtype)
  }
})

test('images map to media with caption only when filename differs from body', () => {
  const file = { url: 'mxc://s/abc', v: 'v2', key: { k: 'k', kty: 'oct', alg: 'A256CTR' }, iv: 'iv', hashes: { sha256: 'h' } }
  const withCaption = mapInbound(msg({ msgtype: 'm.image', body: 'look at this', filename: 'IMG_1.jpg', info: { mimetype: 'image/png', size: 10 }, file }), OWNER)
  assert.deepEqual(withCaption, { kind: 'media', media: 'image', caption: 'look at this', name: 'IMG_1.jpg', mime: 'image/png', size: 10, url: undefined, file })
  const noCaption = mapInbound(msg({ msgtype: 'm.image', body: 'IMG_1.jpg', url: 'mxc://s/abc' }), OWNER)
  assert.equal(noCaption.kind === 'media' && noCaption.caption, '')
  assert.equal(noCaption.kind === 'media' && noCaption.mime, 'image/jpeg')
})

test('voice notes map to audio with an ogg default, files keep their name, video is refused', () => {
  const audio = mapInbound(msg({ msgtype: 'm.audio', body: 'Voice message', url: 'mxc://s/v', 'org.matrix.msc3245.voice': {} }), OWNER)
  assert.equal(audio.kind, 'media')
  if (audio.kind === 'media') {
    assert.equal(audio.media, 'audio')
    assert.equal(audio.mime, 'audio/ogg')
    assert.equal(audio.caption, '')
  }
  const f = mapInbound(msg({ msgtype: 'm.file', body: '../../etc/passwd', url: 'mxc://s/f' }), OWNER)
  assert.equal(f.kind === 'media' && f.name, '.._.._etc_passwd')
  assert.equal(mapInbound(msg({ msgtype: 'm.image', body: 'x' }), OWNER).kind, 'ignore') // no url
  assert.deepEqual(mapInbound(msg({ msgtype: 'm.video', body: 'v.mp4', url: 'mxc://s/v' }), OWNER), { kind: 'video' })
})

test('owner reactions map to reaction events', () => {
  const r = mapInbound({ event_id: '$r', type: 'm.reaction', sender: OWNER, content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$a', key: '✅' } } }, OWNER)
  assert.deepEqual(r, { kind: 'reaction', target: '$a', key: '✅' })
  assert.equal(mapInbound({ type: 'm.reaction', sender: OWNER, content: {} }, OWNER).kind, 'ignore')
})

test('a redaction says what it takes away next to its content, or in it (room version 11)', () => {
  const redaction = (extra: object, sender = OWNER) => mapInbound({ event_id: '$x', type: 'm.room.redaction', sender, content: {}, ...extra }, OWNER)
  assert.deepEqual(redaction({ redacts: '$r' }), { kind: 'redaction', target: '$r' })
  assert.deepEqual(redaction({ content: { redacts: '$r' } }), { kind: 'redaction', target: '$r' })
  assert.equal(redaction({}).kind, 'ignore')
  assert.equal(redaction({ redacts: '$r' }, '@bot:matrix.org').kind, 'ignore')
})

test('approval answers: yes/no words and emoji, nothing else', () => {
  for (const y of ['yes', 'Yes!', 'OK', 'ok.', 'okay', 'y', 'sí', 'vale', '✅', '✔️', '👍', '👍🏽', 'go ahead', 'approve']) assert.equal(parseApprovalAnswer(y), true, y)
  for (const n of ['no', 'No.', 'NOPE', 'deny', '❌', '👎🏻', 'cancel', "don't"]) assert.equal(parseApprovalAnswer(n), false, n)
  for (const x of ['yes but change the subject', 'ok so what about Friday?', 'maybe', '', 'nothing', 'yesterday']) assert.equal(parseApprovalAnswer(x), null, x)
})

test('approval message shows title, quoted detail and the answer hint, then the outcome', () => {
  const pending = approvalText({ title: 'Send an email to Ana', detail: 'To: ana@x.com\nSubject: Friday', status: 'pending' })
  assert.equal(pending, '✋ **Needs your OK:** Send an email to Ana\n\n> To: ana@x.com\n> Subject: Friday\n\n✅ yes · ❌ no')
  assert.match(approvalText({ title: 't', detail: '', status: 'approved' }), /✅ You said yes$/)
  assert.match(approvalText({ title: 't', detail: 't', status: 'denied' }), /^✋ \*\*Needs your OK:\*\* t\n\n❌ You said no$/)
  assert.match(approvalText({ title: 't', detail: 'x'.repeat(5000), status: 'expired' }), / …\n\n⌛ No answer/)
})

test('outbound text joins text parts only; files are listed separately', () => {
  const parts = [
    { type: 'thinking' as const, text: 'hmm' },
    { type: 'text' as const, text: 'Hi there' },
    { type: 'tool' as const, toolCallId: '1', name: 'x', args: '{}', status: 'done' as const },
    { type: 'text' as const, text: ' Done. ' },
    { type: 'file' as const, fileId: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 3 },
  ]
  assert.equal(outboundText(parts), 'Hi there\n\nDone.')
  assert.deepEqual(
    outboundFiles(parts).map((f) => f.fileId),
    ['f1'],
  )
})

test('url joining', () => {
  assert.equal(joinUrl('https://igor.example.org/', '/takeover/abc'), 'https://igor.example.org/takeover/abc')
  assert.equal(joinUrl('https://igor.example.org', 'takeover/abc'), 'https://igor.example.org/takeover/abc')
  assert.equal(joinUrl('https://igor.example.org', 'https://other/x'), 'https://other/x')
})

test('file names are made safe', () => {
  assert.equal(sanitizeName('..'), 'attachment')
  assert.equal(sanitizeName('a\nb.txt'), 'a b.txt')
})

test('action cards become lines with a link into the web app', () => {
  const parts = [
    { type: 'text' as const, text: 'You could connect your calendar.' },
    { type: 'action' as const, action: 'open_connector' as const, target: 'calendar', title: 'Connect your calendar', note: 'Read-only is fine.' },
    { type: 'action' as const, action: 'open_assistant_settings' as const, title: 'My settings' },
  ]
  assert.equal(
    actionLines(parts, 'https://igor.example.org/', 'juniper'),
    'Connect your calendar (Read-only is fine.): https://igor.example.org/plugins/calendar\nMy settings: https://igor.example.org/a/juniper/settings',
  )
  assert.equal(
    actionLines([{ type: 'action', action: 'take_over', target: 'tok', title: 'I need you on the computer', note: 'Solve the captcha' }], 'https://igor.example.org', 'juniper'),
    'I need you on the computer: Solve the captcha\nhttps://igor.example.org/takeover/tok',
  )
  assert.equal(outboundText(parts), 'You could connect your calendar.', 'cards are not text')
  assert.equal(actionLines([{ type: 'text', text: 'x' }], 'https://x', 'a'), '')
})
