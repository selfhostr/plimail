import { describe, expect, it } from 'vitest';
import { type SpamMessage, shouting, siteOf, spamTokens, traits, words } from './features.ts';

const message = (o: Partial<SpamMessage> = {}): SpamMessage => ({
  fromEmail: 'news@mail.shop.example',
  fromName: 'Shop',
  subject: 'Your order',
  replyTo: [],
  recipients: ['me@home.example'],
  accountAddress: 'me@home.example',
  hasAttachments: false,
  listUnsubscribe: false,
  messageId: '<a@shop.example>',
  ...o,
});

describe('junk filter features', () => {
  it('reads the words of a subject once each, lower-cased, without numbers alone or single letters', () => {
    expect(words('WIN a Prize, win 1000 € NOW!')).toEqual(['win', 'prize', 'now']);
    expect(words('Ｆｒｅｅ')).toEqual(['free']);
  });

  it('splits scripts written without spaces into characters', () => {
    expect(words('免费中奖')).toEqual(['免', '费', '中', '奖']);
  });

  it('keeps the fields apart and the sender at three levels', () => {
    const t = spamTokens(message({ fromName: 'Shop Deals', subject: 'Order shipped' }));
    expect(t).toEqual(
      expect.arrayContaining([
        'f:news@mail.shop.example',
        'd:mail.shop.example',
        'o:shop.example',
        's:order',
        's:shipped',
        'n:shop',
        'n:deals',
      ]),
    );
    expect(new Set(t).size).toBe(t.length);
  });

  it('groups subdomains under a country code second level', () => {
    expect(siteOf('mail.shop.co.uk')).toBe('shop.co.uk');
    expect(siteOf('a.b.example.com')).toBe('example.com');
    expect(siteOf('example.ch')).toBe('example.ch');
  });

  it('bounds the tokens of one message', () => {
    const subject = Array.from(
      { length: 500 },
      (_, i) => `word${String.fromCharCode(97 + (i % 26))}${i}`,
    ).join(' ');
    expect(spamTokens(message({ subject })).length).toBe(120);
  });

  it('tells shouting only when there are enough letters', () => {
    expect(shouting('URGENT ACTION REQUIRED')).toBe(true);
    expect(shouting('FYI')).toBe(false);
    expect(shouting('Meeting with the IT team')).toBe(false);
  });

  it('names the traits of a message', () => {
    expect(traits(message())).toEqual([]);
    expect(
      traits(
        message({
          messageId: null,
          subject: '',
          recipients: ['someone@else.example'],
          replyTo: ['claims@other.example'],
          fromName: 'PayPal <service@paypal.com>',
          listUnsubscribe: true,
          hasAttachments: true,
        }),
      ).sort(),
    ).toEqual(
      [
        'attachment',
        'list',
        'name-other-address',
        'no-message-id',
        'no-subject',
        'not-addressed',
        'reply-elsewhere',
      ].sort(),
    );
  });

  it('does not call a reply-to of the same organisation elsewhere, nor the account address in any case', () => {
    const t = traits(message({ replyTo: ['support@help.shop.example'], recipients: ['Me@Home.Example'] }));
    expect(t).not.toContain('reply-elsewhere');
    expect(t).not.toContain('not-addressed');
  });
});
