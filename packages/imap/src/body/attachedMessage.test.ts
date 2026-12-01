import { describe, expect, it } from 'vitest';
import { analyzeStructure, MAX_ATTACHED_MESSAGES, type StructNode } from './structure.ts';

const inner: StructNode[] = [
  { part: '2.1', type: 'text/plain', size: 10 },
  {
    part: '2.2',
    type: 'application/octet-stream',
    size: 4,
    disposition: 'attachment',
    dispositionParameters: { filename: 'notes.txt' },
  },
  {
    part: '2.3',
    type: 'application/octet-stream',
    size: 4,
    disposition: 'attachment',
    dispositionParameters: { filename: 'setup.exe' },
  },
];
const root = (rfc822: Partial<StructNode>): StructNode => ({
  type: 'multipart/mixed',
  childNodes: [
    { part: '1', type: 'text/plain', size: 5 },
    { part: '2', type: 'message/rfc822', size: 900, encoding: '7bit', childNodes: inner, ...rfc822 },
  ],
});

describe('attached messages', () => {
  it('lists a forward-as-attachment as one .eml and does not file its parts as the outer message', () => {
    const a = analyzeStructure(
      root({ disposition: 'attachment', envelope: { subject: 'Quarterly\r\nreport' } }),
    );
    expect(a.bodyParts.map((p) => p.part)).toEqual(['1']);
    expect(a.attachments).toHaveLength(1);
    expect(a.attachments[0]).toMatchObject({
      part: '2',
      type: 'message/rfc822',
      filename: 'Quarterly report.eml',
      size: 900,
      disposition: 'attachment',
    });
  });

  it('records the inner files on the .eml, risky ones first', () => {
    const a = analyzeStructure(root({ disposition: 'attachment' }));
    expect(a.attachments[0]?.contains).toEqual([
      { filename: 'setup.exe', type: 'application/octet-stream' },
      { filename: 'notes.txt', type: 'application/octet-stream' },
    ]);
  });

  it('uses the declared file name', () => {
    const a = analyzeStructure(root({ dispositionParameters: { filename: 'fwd.eml' } }));
    expect(a.attachments[0]?.filename).toBe('fwd.eml');
  });

  it('keeps showing the original of a bounce report, which carries no file mark', () => {
    const a = analyzeStructure(root({}));
    expect(a.bodyParts.map((p) => p.part)).toEqual(['1', '2.1']);
    expect(a.attachments.map((x) => x.part)).toEqual(['2.2', '2.3']);
  });

  it('caps the attached messages it lists', () => {
    const many: StructNode = {
      type: 'multipart/mixed',
      childNodes: Array.from({ length: MAX_ATTACHED_MESSAGES + 5 }, (_, i) => ({
        part: String(i + 1),
        type: 'message/rfc822',
        disposition: 'attachment',
        childNodes: [{ part: `${i + 1}.1`, type: 'text/plain', size: 1 }],
      })),
    };
    expect(analyzeStructure(many).attachments).toHaveLength(MAX_ATTACHED_MESSAGES);
  });
});
