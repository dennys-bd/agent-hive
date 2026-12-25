import type { ErrorTextKey } from './error-texts-en.js';

// error-texts-en.ts in Portuguese (#1321): keys, allowed values and JSON shapes stay as the file writes them
export const errorTextsPt: Record<ErrorTextKey, string> = {
  'config.problem.absolutePath': '"{field}" precisa ser um caminho absoluto',
  'config.problem.required': '"{field}" é obrigatório',
};
