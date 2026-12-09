// The community server tells assistants to run `pass-cli login` in a terminal. Signing in is the owner's to do, in igor.
export function plainRunner(run, over, signedOut) {
  return async (...args) => {
    try {
      return await run(...args)
    } catch (e) {
      // its own sign-in error hides what pass-cli said in `details`
      const said = e?.details ?? String(e?.message ?? e)
      if (new RegExp(over).test(said)) throw new Error(signedOut)
      throw e?.name === 'PassCliAuthError' ? new Error(`Proton Pass: ${said.trim().slice(0, 500)}`) : e
    }
  }
}
