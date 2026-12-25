// The English texts of a config's problems and of a start's failures (#1321). A config problem's text is also its error's message, which the
// CLI, hive.log and the settings routes read: changing one changes them. No import: config.ts and shortcuts.ts reach it, and i18n.ts
// imports shortcuts.ts.
export const errorTextsEn = {
  'config.problem.absolutePath': '"{field}" must be an absolute path',
  'config.problem.required': '"{field}" is required',
} as const;

export type ErrorTextKey = keyof typeof errorTextsEn;
