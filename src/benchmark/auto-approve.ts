// #1090: a benchmark run presses its own gates, through the run daemon's own routes, as a person would press them.

/** A route's answer with an error status (spec decision 5): a refusal, which ends the round. Its message quotes the route's own error. Any
 *  other failure (a timeout, a refused connection) got no answer, so the next read tries again. */
export class RefusedError extends Error {}
