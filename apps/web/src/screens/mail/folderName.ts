// The rule of a folder's name, apart from the dialog that asks for one: the left column checks names too.
import { t } from '../../strings.ts';

/** A folder name: 1 to 255 characters, no control character, as the server takes it. */
export function folderNameError(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return t.folderActions.nameRequired;
  if (trimmed.length > 255) return t.folderActions.nameTooLong;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return t.folderActions.nameInvalid;
  return null;
}
