// WWW-Authenticate (RFC 9110 section 11.6.1) split into its challenges, so that a scheme name inside a quoted
// parameter (`Bearer realm="Basic"`) is never taken for an offer. Each challenge keeps its own text, which
// is what the Digest answer (digestHeader of @plimail/calendar) is computed from.

export type Challenge = { scheme: string; raw: string };

const TOKEN = /[!#$%&'*+.^_`|~0-9A-Za-z-]/;

export function parseChallenges(header: string): Challenge[] {
  const out: Challenge[] = [];
  const n = header.length;
  let i = 0;
  const at = (k: number) => header[k] ?? '';
  const skip = (re: RegExp) => {
    while (i < n && re.test(at(i))) i++;
  };
  const token = (): string => {
    const start = i;
    while (i < n && TOKEN.test(at(i))) i++;
    return header.slice(start, i);
  };
  /** A quoted-string starting at `i` (on the opening quote), escapes honoured. */
  const quoted = () => {
    i++;
    while (i < n && at(i) !== '"') i += at(i) === '\\' ? 2 : 1;
    i++;
  };

  while (i < n) {
    skip(/[\s,]/);
    if (i >= n) break;
    const start = i;
    const scheme = token();
    if (!scheme) {
      // Not a challenge: step over the character (or the quoted string) and look again.
      if (at(i) === '"') quoted();
      else i++;
      continue;
    }
    let end = i;
    // Parameters (`name=value`, value a token or a quoted string) or a token68, separated by commas.
    for (;;) {
      const before = i;
      skip(/[\s,]/);
      if (i >= n) break;
      const nameStart = i;
      const name = token();
      if (!name) {
        if (at(i) === '"') {
          quoted();
          end = i;
          continue;
        }
        i = before;
        break;
      }
      skip(/[ \t]/);
      if (at(i) !== '=') {
        // A token with no `=`: the next challenge starts here.
        i = nameStart;
        break;
      }
      i++;
      if (at(i) === '=') {
        // token68 padding (`abc==`).
        skip(/=/);
        end = i;
        continue;
      }
      skip(/[ \t]/);
      if (at(i) === '"') quoted();
      else token();
      end = i;
    }
    out.push({ scheme: scheme.toLowerCase(), raw: header.slice(start, end).trim() });
    if (i <= start) i = start + scheme.length;
  }
  return out;
}
