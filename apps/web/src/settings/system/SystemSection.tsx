import { AdvancedSection } from '../advanced/AdvancedSection.tsx';
import { Groups } from '../kit/Kit.tsx';
import { AboutGroup, HelpGroup } from './AboutPart.tsx';

/** Réglages > Aide et à propos: the help, the version, and what to try when something is wrong. */
export function SystemSection() {
  return (
    <Groups>
      <HelpGroup />
      <AboutGroup />
      <AdvancedSection />
    </Groups>
  );
}
