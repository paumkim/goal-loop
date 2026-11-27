/**
 * Minimal per-key promise-chain serialiser shared by the goal store and the agent inbox.
 * A task starts only after the previous task for that key settles — success or failure — so one
 * rejected write cannot wedge the chain. The task's own result (or rejection) goes to its caller;
 * the chain itself never rejects. The map is owned by the caller so it can also be drained/awaited.
 */
export function enqueueSerialized<K, T>(chains: Map<K, Promise<unknown>>, key: K, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const chain = run.then(() => {}, () => {})
  chains.set(key, chain)
  void chain.then(() => {
    if (chains.get(key) === chain) chains.delete(key)
  })
  return run
}
