// Internal read-only boundary. The vault/SDK stay in the trusted owner process.
// Only a typed local snapshot crosses back, never credentials or raw balances.
export function createPaperReadonlyProbe({resolvePaper, readAccount, now = Date.now}) {
  return async function probe({pipeline,signal} = {}) {
    const denied = {status:'denied',readOnly:true}
    if (signal?.aborted || typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline)) return denied
    const binding = await resolvePaper(pipeline)
    if (signal?.aborted || binding?.pipeline !== pipeline || binding.venue !== 'broker-paper' || binding.paperOnly !== true || !binding.accountRef) return denied
    const {accountRef,epoch} = binding
    const result = await readAccount({pipeline,accountRef,epoch,signal})
    const current = await resolvePaper(pipeline)
    if (signal?.aborted || current?.accountRef !== accountRef || current?.epoch !== epoch || current?.pipeline !== pipeline ||
        current.venue !== 'broker-paper' || current.paperOnly !== true || result?.accountRef !== accountRef || result?.venue !== 'broker-paper' || result?.accountReadable !== true) return denied
    return {status:'verified',venue:'broker-paper',readOnly:true,checkedAt:now()}
  }
}
