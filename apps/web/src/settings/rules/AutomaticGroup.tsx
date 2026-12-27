// Réglages > Courrier > Tri et réponse automatiques: the out-of-office reply, then what sorts the mail as it arrives, each
// with its own dialog.
import { useState } from 'react';
import { hasRuleSeed } from '../../screens/mail/actions/ruleSeed.ts';
import { AutoreplyRow } from '../autoreply/AutoreplyRow.tsx';
import { Group, Manage } from '../kit/Kit.tsx';
import { PromotionsSetting } from '../promotions/PromotionsSetting.tsx';
import { BlockList } from './BlockList.tsx';
import { PlimailRules } from './PlimailRules.tsx';
import { ServerFilters } from './ServerFiltersGroup.tsx';
import { rt } from './strings.ts';

export function AutomaticGroup() {
  // « Créer une règle à partir de ce mail » leads here with a rule to finish: straight to its form.
  const [toFinish] = useState(hasRuleSeed);
  return (
    <Group title={rt.automatic} at="rules">
      <AutoreplyRow />
      <PromotionsSetting />
      <Manage label={rt.rules} startOpen={toFinish}>
        <PlimailRules />
      </Manage>
      <Manage label={rt.blocked}>
        <BlockList />
      </Manage>
      <Manage label={rt.server}>
        <ServerFilters />
      </Manage>
    </Group>
  );
}
