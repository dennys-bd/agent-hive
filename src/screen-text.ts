// #955, #1083: a pty's screen as plain text, for the setup-token parse (claude-account.ts) and a benchmark run's startup guard
// (benchmark/startup-guard.ts), which both match words Claude Code's renderer draws between escapes.

// CSI, OSC (ended by BEL or ST), any other ESC sequence, and the line breaks
// biome-ignore lint/suspicious/noControlCharactersInRegex: the screen's escapes are what is replaced
const SCREEN_CONTROLS = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[ -/]*[0-~]|[\r\n]/g;

/** The raw screen with every escape sequence, `\r` and `\n` turned into a space: deleting one would glue two runs into one. */
export const plainScreen = (raw: string): string => raw.replace(SCREEN_CONTROLS, ' ');
