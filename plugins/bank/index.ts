import { type Account, definePlugin, type Igor, SignedOut, tool, z } from 'igor/plugin'
import { BankError, call } from './api'
import { Banking, Store, works } from './banking'
import { connect, end } from './connect'

/** Nothing works any more: that's for the owner to put right, not for the assistant. */
async function orSignedOut<T>({ dir, owner, signal }: Igor, run: (b: Banking) => Promise<T>): Promise<T> {
  const store = new Store(dir)
  const none = async () => !(await store.read()).banks.some(works)
  if (await none()) throw new SignedOut()
  try {
    return await run(new Banking(store, owner.name || 'the owner', signal))
  } catch (e) {
    if (e instanceof BankError && (e.code === 'KEY_REFUSED' || (e.code === 'RECONNECT_REQUIRED' && (await none())))) throw new SignedOut()
    throw e
  }
}

const account = { bankId: z.string().describe('from bank_list_accounts'), accountId: z.string().describe('from bank_list_accounts') }

export default definePlugin({
  async connect(igor) {
    await connect(igor)
    return {}
  },

  check: (igor) =>
    orSignedOut(igor, async ({ store, signal }): Promise<Account> => {
      const { app, banks } = await store.read()
      // this doesn't count as looking at an account, which banks allow only a few times a day
      await call(app!, '/application', signal)
      const soonest = banks.filter(works).sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))[0]
      const day = new Date(soonest.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: igor.owner.timezone })
      return { account: [...new Set(banks.map((b) => b.aspsp.name))].join(', '), extra: `until ${day}` }
    }),

  async disconnect({ dir, signal }) {
    const { app, banks } = await new Store(dir).read()
    if (app) await Promise.all(banks.map((b) => end(app, b, signal)))
  },

  tools: {
    list_accounts: tool({
      about: 'The owner’s banks and accounts (ids, names, currencies, until when igor may look). Get ids from here each time: they change when a bank is connected again. It doesn’t have balances.',
      input: {},
      run: (_, igor) => orSignedOut(igor, async (b) => ({ banks: await b.list() })),
    }),
    get_balances: tool({
      about: 'Live balances of one account. Amounts are decimal strings with a currency; say which balance you mean (available or booked), and when it was fetched if freshness matters.',
      input: account,
      run: (a, igor) => orSignedOut(igor, (b) => b.balances(a.bankId, a.accountId)),
    }),
    get_transactions: tool({
      about:
        'Transactions of one account for a date range. Follow nextCursor with the same account until complete=true before you claim the full history. A pending and a booked record can be the same payment; identical payments without ids of the bank’s can both be real. Summarise; never save raw lists of transactions to memory. Banks allow only a few looks a day: don’t ask twice for the same.',
      input: {
        ...account,
        dateFrom: z.string().optional().describe('YYYY-MM-DD'),
        dateTo: z.string().optional().describe('YYYY-MM-DD'),
        cursor: z.string().optional().describe('nextCursor of the call before'),
        maxPages: z.number().int().min(1).max(10).default(3),
      },
      run: (a, igor) => orSignedOut(igor, (b) => b.transactions(a)),
    }),
  },
})
