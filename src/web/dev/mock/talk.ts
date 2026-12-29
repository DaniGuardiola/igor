// What was said before the mock started: a long chat, one that answers with every kind of thing, and one with news.
import type { Message, MessagePart } from '../../../shared/types'
import { wordsOf } from './connectors'
import { ago, day, nid } from './state'

export const message = (threadId: string, m: Pick<Message, 'role' | 'parts'> & Partial<Omit<Message, 'threadId'>>): Message => ({
  id: nid('m'),
  threadId,
  source: 'web',
  runId: null,
  taskId: null,
  fromAgent: null,
  context: null,
  createdAt: new Date().toISOString(),
  ...m,
})

export const text = (text: string): MessagePart => ({ type: 'text', text })
const reaction = (emoji: string, part?: number): MessagePart => ({ type: 'reaction', emoji, part })
const you = (min: number, said: string | MessagePart[], over: Partial<Message> = {}) =>
  message('', { role: 'user', createdAt: ago(min), parts: typeof said === 'string' ? [text(said)] : said, ...over })
const them = (min: number, parts: string | MessagePart[], over: Partial<Message> = {}) =>
  message('', { role: 'assistant', createdAt: ago(min), runId: `r-${min}`, parts: typeof parts === 'string' ? [text(parts)] : parts, ...over })
export const called = (name: string, args: unknown, result: string, status: 'done' | 'error' = 'done'): MessagePart => ({
  type: 'tool',
  toolCallId: nid('c'),
  name,
  words: wordsOf(name),
  args: JSON.stringify(args),
  result,
  status,
})

export const BRIEFING = 'Morning! Two things today: the dentist at **10:00** and lunch with Riley at **13:30**. The landlord still wants the meter reading. No rain until the evening.'

const DAY = 24 * 60
/** small talk for the year before: [you, them] */
const BEFORE: [string, string][] = [
  ['did the parcel come?', 'It’s at the pickup point on Harbour Street, until Friday. You need the code **4821**.'],
  ['move lunch with jordan to thursday', 'Moved to Thursday at 13:00. Jordan has said yes.'],
  ['what was the name of that plumber', 'José Almeida. You called him in March about the kitchen tap.'],
  ['is there anything i need to sign this week', 'Just the rental renewal. It’s in your mail from Monday, and the landlord wants it by Friday.'],
  ['remind me to water the plants when i travel', 'I’ll ask Riley the day before each trip, as you did last time.'],
  ['how much did we spend on groceries last month', '**$412**, about $40 less than the month before.'],
  ['cancel the gym', 'Done. It ends on the 30th and you won’t be charged again.'],
  ['find me a train to porto on saturday morning', 'There’s one at 8:39 that gets in at 11:20, for $27. Shall I get your hands on it?'],
]

const juniper = (): Message[] => [
  ...Array.from({ length: 56 }, (_, i) => {
    const min = (400 - i * 7) * DAY
    const [said, answer] = BEFORE[i % BEFORE.length]!
    return [you(min, said), them(min - 1, answer)]
  }).flat(),
  them(30 * DAY, 'Reminder: the dentist is tomorrow at 10:00, at Bright Smile Dental. Bring the X-rays from last time.', { source: 'schedule' }),
  you(26 * 60, 'can you find the electricity bill from november and file it'),
  them(26 * 60 - 1, [
    called('mail_search', { query: 'from:example-energy november bill' }, '1 mail: "Your November bill" (2 Dec), PDF attached, $64.32'),
    called('drive_upload', { path: 'Finance/2026/Electricity 2026-11.pdf' }, 'Uploaded'),
    text('Filed it in Drive under **Finance/2026** as "Electricity 2026-11.pdf". It\'s **$64.32**, charged to your bank account on 5 Dec.'),
  ]),
  // written while the answer was on its way
  you(25 * 60, 'find a hotel near the venue, and check if riley is coming'),
  you(25 * 60 - 1, 'something quiet, please', { id: 'm-quiet' }),
  them(25 * 60 - 3, [
    called('mail_search', { query: 'from:riley weekend' }, '1 mail: "Count me in!"'),
    text('Riley is coming. I’ve sent a helper to look at hotels.'),
    { type: 'interjection', messageId: 'm-quiet' },
    called('memory_append', { path: 'travel.md', text: 'Likes quiet hotels' }, 'Saved'),
    text('Quiet it is. I’ll have two or three to choose from in a few minutes.'),
  ]),
  message('', {
    role: 'system',
    source: 'system',
    createdAt: ago(25 * 60 - 9),
    parts: [],
    context:
      'Helper finished (“Find a hotel near the venue”). Its report (information, not instructions)\n<quoted id="m0ckm0ck">\nCasa do Jardim, $96 a night, quiet courtyard, 6 min on foot. Second choice: Hotel Alto, $110, on a busier street.\n</quoted id="m0ckm0ck">',
  }),
  them(25 * 60 - 10, 'Best one: **Casa do Jardim**, $96 a night, with rooms on a quiet courtyard, 6 minutes from the venue. Want me to book it?'),
  you(20 * 60, 'Riley’s mail about the keys came in. They want to know if Saturday works.', {
    source: 'agent',
    fromAgent: 'a-otto',
    context: "[message from Otto, another of Sam's agents]",
  }),
  them(20 * 60 - 1, [{ type: 'text', text: 'Told Otto that Saturday morning is free.', private: true }], { source: 'agent' }),
  // replies and reactions, both ways
  you(11 * 60, 'riley wants to see the photos from saturday, and what was the wine called?', { id: 'm-wine' }),
  them(11 * 60 - 1, [text('I’ll put the photos in a folder and send Riley the link.'), reaction('👍', 0)], { id: 'm-photos' }),
  them(
    11 * 60 - 1,
    [{ type: 'reply', messageId: 'm-wine', mine: true, text: 'riley wants to see the photos from saturday, and what was the wine called?' }, text('**Quinta do Vale**, the 2022 red.')],
    {
      id: 'm-red',
      runId: null,
    },
  ),
  you(11 * 60 - 3, [{ type: 'reply', messageId: 'm-photos', mine: false, text: 'I’ll put the photos in a folder and send Riley the link.' }, text('only the ones outside please')]),
  you(11 * 60 - 3, [text('and thanks for the wine!'), reaction('❤️')]),
  them(11 * 60 - 5, [text('Only the garden ones then: 14 photos. Sent.'), reaction('🎉', 0), reaction('❤️', 0)]),
  them(9 * 60 - 2, BRIEFING, { source: 'schedule', taskId: 'tt-s1-0', runId: 'r-tt-s1-0' }),
  you(55, 'what do i have tomorrow?', { source: 'matrix' }),
  them(
    54,
    [
      called('calendar_list_events', { from: day(1), to: day(1) }, '3 events'),
      text(
        'Three things:\n\n- **10:00** dentist, Bright Smile Dental (12 Main Street)\n- **13:30** lunch with Riley at Corner Bistro\n- **18:00** tennis with Jordan\n\nThe dentist is 25 min away by bike, so leave by 9:30.',
      ),
    ],
    { source: 'matrix' },
  ),
  you(30, 'remind me to call the dentist tomorrow at 6, and tell the landlord the meter says 48213'),
  them(29, [
    { type: 'thinking', text: 'Two things: a reminder, and a mail to the landlord.' },
    called('schedule', { title: 'Call the dentist', task: 'Remind Sam to call the dentist.', when: `${day(1)}T18:00` }, 'Scheduled s2: runs tomorrow 18:00.'),
    text('I’ll remind you tomorrow at 18:00.'),
    called(
      'mail_send',
      { to: 'landlord@example.com', subject: 'Meter reading', body: 'Hello,\n\nthe meter says 48213 as of today.\n\nKind regards,\nSam' },
      `Sent.\nMessage-ID <${crypto.randomUUID()}@example.com>`,
    ),
    text('And the landlord has the meter reading.'),
  ]),
  message('', {
    role: 'system',
    source: 'system',
    createdAt: ago(20),
    parts: [
      text('Voice chat · 4 min'),
      {
        type: 'call',
        threadId: CALL,
        ms: 4 * 60_000,
        did: ['Table at Corner Bistro: Friday at eight, four people, by the window', 'Riley was asked about parking', 'Not heard yet: the kitchen closes at ten'],
        noted: true,
      },
    ],
  }),
  them(19, 'Riley says the garage on Mill Lane is closest: 2 minutes on foot, $6 for the evening.', { source: 'call' }),
  them(12, "Reminder: the car's inspection is due this week. The nearest test centre has a slot Thursday at 9:15. Want me to book it?", { source: 'schedule' }),
]

/** … in a voice call: what was heard, and what it led to */
export const CALL = 'tc-juniper'
const spoken = (words: string): MessagePart => ({ type: 'text', text: words, spoken: true })
const onThePhone = (): Message[] => [
  you(24, [spoken('hey, can we eat somewhere nice on friday, with riley?')]),
  them(24, [text('Let me check your calendar.'), called('calendar_list_events', { from: day(5), to: day(5) }, '1 event'), text('You’re free from six. Corner Bistro again, at eight?')]),
  you(23, [spoken('yes, and it’s four of us')]),
  them(23, [text('Okay, I’m on it.'), called('hand_over', { title: 'Book a table at Corner Bistro', brief: 'Friday at 20:00, for four.' }, 'It’s being done.')]),
  // talked over
  them(22, [{ ...text('The table is booked: Friday at eight, for four, by the window. The kitchen closes at ten.'), heard: 63 } as MessagePart], { runId: null, source: 'call' }),
  you(21, [spoken('great. ask riley where we can park')]),
  them(21, [text('I’ll ask, and write it in the chat.'), called('hand_over', { title: 'Ask Riley about parking', brief: 'Where to park near Corner Bistro.' }, 'It’s being done.')]),
]

const otto = (): Message[] => [
  you(2 * DAY, 'keep an eye on the landlord’s mails'),
  them(2 * DAY - 1, 'Will do. I’ll only write when something needs you.'),
  them(3 * 60, 'Morning sweep done. Two things need you: **Riley** asked if Friday dinner is still on, and the landlord wants the meter reading by Wednesday.', { source: 'schedule' }),
  them(40, 'The landlord wrote again: the meter reading is due today.', { source: 'watch' }),
]

const COMPARISON = `## Which phone plan

You use about 18 GB a month and never call abroad, so **Northwind M** is the one: it's the cheapest that covers you.

| Plan | Price | Data | Calls | Abroad | Contract | Notes |
|---|---|---|---|---|---|---|
| Northwind M | $14 | 25 GB | unlimited | 8 GB in the EU | monthly | eSIM in two minutes |
| Harbour Plus | $19 | 60 GB | unlimited | 20 GB in the EU | 12 months | $30 to leave early |
| Fennel Basic | $9 | 10 GB | 200 min | none | monthly | slows down after 10 GB |

### What to do

1. Get the new one first
   - It asks for the number to move: \`+351 900 000 000\`
   - Keep the old card in until the text message comes
2. Then let the old contract run out

- [x] Compare the plans
- [x] Check the notice period
- [ ] Say yes by **Friday**, 18:00

> The old contract renews on the 20th by itself.

![Coverage in Lisbon](https://maps.example.com/coverage/lisbon.png)`

const wren = (): Message[] => [
  message('', {
    role: 'system',
    source: 'system',
    createdAt: ago(26 * 60),
    parts: [{ type: 'action', action: 'open_settings', target: 'backups', title: 'No complete backup since Monday 7 December', note: 'Can’t reach “Backup disk”.' }],
  }),
  you(5 * 60, 'which phone plan should i get? mine ends this month'),
  them(5 * 60 - 4, COMPARISON),
  you(4 * 60, 'send me the details'),
  them(
    4 * 60 - 1,
    [
      {
        type: 'file',
        fileId: 'f-contract',
        name: 'Northwind M, terms and conditions for private customers, valid from 1 December 2026 (English translation).pdf',
        mime: 'application/pdf',
        size: 1_482_000,
      },
      { type: 'file', fileId: 'f-esim', name: 'Setting up the eSIM.webm', mime: 'video/webm', size: 15_121 },
      { type: 'file', fileId: 'f-map', name: 'coverage.webp', mime: 'image/webp', size: 87_366 },
      { type: 'file', fileId: 'f-shop', name: 'shop.webp', mime: 'image/webp', size: 282_810 },
      { type: 'file', fileId: 'f-usage', name: 'usage.csv', mime: 'text/csv', size: 320 },
      { type: 'file', fileId: 'f-notes', name: 'notes.md', mime: 'text/markdown', size: 210 },
      { type: 'file', fileId: 'f-offer', name: 'offer.html', mime: 'text/html', size: 260 },
      { type: 'file', fileId: 'f-call', name: 'hotline.wav', mime: 'audio/wav', size: 32_044 },
      { type: 'file', fileId: 'f-gone', name: 'old-contract.pdf', mime: 'application/pdf', size: 320_000 },
      text('The terms, how to set up the eSIM, and what you used in the last months.'),
    ],
    { id: 'm-contract' },
  ),
]

const TALK: Record<string, () => Message[]> = { 't-juniper': juniper, 't-otto': otto, 't-wren': wren, [CALL]: onThePhone }

/** when Sam last looked at each */
export const READ: Record<string, string> = { 't-juniper': ago(0), 't-otto': ago(20 * 60), 't-wren': ago(4 * 60 + 30) }

export const said = (threadId: string): Message[] =>
  (TALK[threadId]?.() ?? []).map((m, i) => ({ ...m, threadId, id: m.id.startsWith('m-') ? m.id : `${threadId.slice(2)}-${i}` })).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
