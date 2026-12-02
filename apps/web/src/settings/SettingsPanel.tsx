import { IconChevronDown, IconChevronRight, IconClose, IconSearch } from '@plimail/ui';
import { type ReactNode, useId, useState } from 'react';
import { Button, Dialog, Link, Modal, ModalOverlay } from 'react-aria-components';
import { useAccounts } from '../app/api.ts';
import { t } from '../strings.ts';
import { AccountsList } from './AccountsList.tsx';
import { fold, GeneralFields, matchingSettings } from './GeneralFields.tsx';
import s from './Panel.module.css';
import { Icon, type PanelSection, panelGeneralIcon, panelSections } from './sections.tsx';

type Props = {
  isOpen: boolean;
  onClose: () => void;
  /** Where the panel is drawn: inside the app frame, as in the mockup, not on the body. */
  container: HTMLElement | null;
};

/** A section's header button and, when it is open, its body. */
function Section({
  open,
  onToggle,
  icon,
  name,
  meta,
  accent,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  icon: ReactNode;
  name: string;
  meta?: string | undefined;
  accent?: boolean;
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <>
      <Button
        className={`${s.sec} ${open && accent ? s.open : ''}`}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onPress={onToggle}
      >
        <span className={accent ? undefined : s.muted} style={{ display: 'flex' }}>
          {icon}
        </span>
        <span className={s.name}>{name}</span>
        {meta && <span className={s.meta}>{meta}</span>}
        <span className={s.muted} style={{ display: 'flex' }}>
          {open ? <IconChevronDown size="sm" /> : <IconChevronRight size="sm" />}
        </span>
      </Button>
      {open && (
        <div id={bodyId} className={s.body}>
          {children}
        </div>
      )}
    </>
  );
}

function SectionBody({ section }: { section: PanelSection }) {
  return section.id === 'accounts' ? <AccountsList variant="panel" /> : <p className={s.soon}>{t.soon}</p>;
}

/** The settings as a 440 px panel on the right (docs/design/ReglagesPanneau.dc.html). */
export function SettingsPanel({ isOpen, onClose, container }: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(['general']));
  const accounts = useAccounts();
  const searching = query.trim() !== '';
  const q = fold(query.trim());

  const showGeneral = !searching || matchingSettings('panel', query).length > 0;
  const sections = panelSections.filter((x) => !searching || fold(x.name).includes(q));
  const toggle = (id: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(o) => !o && onClose()}
      isDismissable
      UNSTABLE_portalContainer={container ?? undefined}
      shouldCloseOnInteractOutside={(el) => !el.closest('[data-profile]')}
      className={s.overlay}
    >
      <Modal className={s.panel}>
        <Dialog aria-label={t.settings} className={s.dialog}>
          {({ close }) => (
            <>
              <header className={s.header}>
                <h1 className={s.title}>{t.settings}</h1>
                <Link href="/settings/general" className={s.large} onPress={close}>
                  {t.settingsPage.openLarge}
                </Link>
                <Button className={s.close} aria-label={t.settingsPage.close} onPress={close}>
                  <IconClose />
                </Button>
              </header>

              <div className={s.searchWrap}>
                <label className={s.search}>
                  <IconSearch size="sm" />
                  <input
                    aria-label={t.settingsPage.search}
                    placeholder={t.settingsPage.search}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              </div>

              <div className={s.list}>
                {showGeneral && (
                  <Section
                    accent
                    open={searching || open.has('general')}
                    onToggle={() => toggle('general')}
                    icon={panelGeneralIcon}
                    name={t.sections.general}
                  >
                    <GeneralFields variant="panel" query={query} />
                  </Section>
                )}
                {sections.map((x) => (
                  <Section
                    key={x.id}
                    open={open.has(x.id)}
                    onToggle={() => toggle(x.id)}
                    icon={<Icon d={x.icon} />}
                    name={x.name}
                    meta={x.id === 'accounts' && accounts.data ? String(accounts.data.length) : undefined}
                  >
                    <SectionBody section={x} />
                  </Section>
                ))}
                {!showGeneral && sections.length === 0 && <p className={s.none}>{t.settingsPage.noMatch}</p>}
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
