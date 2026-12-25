/** Gives up on a server that never answers. The connection of the queue waits for
 * Redis without end when it is down. */
export function withinTimeout<T>(work: Promise<T>, ms = 2_000): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
