import { describe, expect, it } from 'vitest';
import { generateScript } from './generate.ts';
import { scriptForwardTargets } from './targets.ts';

describe('scriptForwardTargets', () => {
  it('reads redirect and notify mailto targets, never words inside strings or comments', () => {
    const src = [
      'require ["copy", "enotify"];',
      '# redirect "comment@nope.example";',
      'if header :contains "subject" "redirect \\"x@nope.example\\";" { redirect :copy "a@one.example"; }',
      'redirect "B@two.example";',
      'notify :message "hi" "mailto:c%40three.example?subject=x";',
      'notify "xmpp:d@four.example";',
      'redirect "a@one.example";',
    ].join('\r\n');
    expect(scriptForwardTargets(src)).toEqual(['a@one.example', 'B@two.example', 'c@three.example']);
  });

  it("reads Plimail's own script", () => {
    const script = generateScript(
      {
        rules: [
          {
            name: 'r',
            logic: 'all',
            conditions: [{ field: 'subject', operator: 'contains', value: 'redirect "z@z.example";' }],
            actions: [{ type: 'redirect', address: 'me@else.example', copy: true }],
            stop: false,
          },
        ],
        vacation: null,
      },
      { extensions: ['copy'] },
    );
    expect(scriptForwardTargets(script)).toEqual(['me@else.example']);
  });
});
