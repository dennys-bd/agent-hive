// A figure that does not read is absent and the page shows a dash for it: one of them must not cost the others, and every 10 s is no place for a log line
export async function attempt<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}
