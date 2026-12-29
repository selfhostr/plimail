// The line above a mail of the Promotions folder: why it is here, and the way back.
import { Button } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { IconPromotions } from '../mail/icons.tsx';
import { notPromotion } from './correct.ts';
import s from './Promotions.module.css';
import { inPromotions, usePromotions } from './state.ts';
import { pm } from './strings.ts';

type Mail = {
  id: string;
  account_id: string;
  folder: string;
  from_name: string | null;
  from_email: string | null;
};

export function PromotionBanner({ mail, onLeave }: { mail: Mail; onLeave: () => void }) {
  const qc = useQueryClient();
  const state = usePromotions().data;
  // Where nothing can be moved (read-only), there is no way back to offer.
  const movable = state?.accounts.find((a) => a.accountId === mail.account_id)?.available;
  if (!movable || !inPromotions(state, mail.account_id, mail.folder)) return null;
  return (
    <section className={s.banner} aria-label={pm.filedHere}>
      <IconPromotions />
      <span className={s.bannerText}>{pm.filedHere}</span>
      <Button
        onPress={() => {
          onLeave();
          void notPromotion(qc, mail.id, mail.from_name || mail.from_email || '');
        }}
      >
        {pm.notPromotion}
      </Button>
    </section>
  );
}
