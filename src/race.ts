/** First useful result wins; losers are aborted and fully settled before returning. */
export async function raceUseful<T>(
  tasks: Array<(signal: AbortSignal) => Promise<T>>,
  useful: (value: T) => boolean,
  parent: AbortSignal,
): Promise<{ result: T | null; errors: unknown[] }> {
  const stop = new AbortController();
  const signal = AbortSignal.any([parent, stop.signal]);
  const errors: unknown[] = [];
  const jobs = tasks.map(async task => {
    try {
      const result = await task(signal);
      if (!useful(result)) throw new Error("No useful result");
      return result;
    } catch (error) {
      errors.push(error);
      throw error;
    }
  });
  let result: T | null = null;
  try { result = await Promise.any(jobs); } catch { /* All attempts exhausted. */ }
  finally {
    stop.abort();
    await Promise.allSettled(jobs);
  }
  return { result, errors };
}
