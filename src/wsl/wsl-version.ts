// Which WSL a kernel is (#941), out of the helper's entry (#1338): the server reads it too, and must not load the helper's program.

/** The WSL version osrelease names (#941): 2 for microsoft-standard (4.19 kernels lack the -WSL2 suffix), 1 for WSL1's capitalised
 *  Microsoft, null off WSL or when it cannot be read. */
export function wslVersionOf(readOsRelease: () => string): 1 | 2 | null {
  let release: string;
  try {
    release = readOsRelease();
  } catch {
    return null;
  }
  if (release.includes('microsoft-standard')) return 2;
  return release.includes('Microsoft') ? 1 : null;
}
