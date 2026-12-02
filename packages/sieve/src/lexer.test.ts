import { describe, expect, it } from 'vitest';
import { lex, preludeEnd } from './lexer.ts';

describe('preludeEnd', () => {
  it('stops at the first command that is not require', () => {
    expect(preludeEnd('# hi\r\nrequire "a";\r\nrequire ["b", "c"]; # x\r\nkeep;\r\n')).toBe(
      '# hi\r\nrequire "a";\r\nrequire ["b", "c"]; # x\r\n'.length,
    );
    expect(preludeEnd('keep;\r\n')).toBe(0);
    expect(preludeEnd('require "a"; keep;')).toBe('require "a";'.length);
  });
});

describe('lex', () => {
  it('tells strings, comments and words apart', () => {
    const src = 'if header :is "s" "a\\"b # c" /* "x" */ # "y"\r\n{ keep; }';
    expect(lex(src).map((t) => (t.type === 'comment' ? 'comment' : t.value))).toEqual([
      'if',
      'header',
      ':is',
      's',
      'a"b # c',
      'comment',
      'comment',
      '{',
      'keep',
      ';',
      '}',
    ]);
  });
});
