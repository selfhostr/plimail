import { useRouter } from '@tanstack/react-router';
import { useId, useMemo } from 'react';
import type { AdminSectionId } from '../../admin/sections.ts';
import { t } from '../../strings.ts';
import { sw } from './copy.ts';
import { findSettings, hrefOf, type Setting, whereIs } from './index.ts';
import { reveal } from './reveal.ts';
import s from './SearchResults.module.css';

/** The settings a search finds, under the tabs it finds: each with where it is; opening one brings its row into view. */
export default function SearchResults({
  query,
  mayOpen,
  others,
  onOpen,
}: {
  query: string;
  mayOpen: (page: AdminSectionId) => boolean;
  /** Tabs or pages match too: then nothing here is not « nothing found ». */
  others: boolean;
  onOpen: () => void;
}) {
  const heading = useId();
  const router = useRouter();
  const found = useMemo(() => findSettings(query, mayOpen), [query, mayOpen]);
  if (found.length === 0) return others ? null : <p className={s.none}>{t.settingsPage.noMatch}</p>;
  const open = (setting: Setting) => {
    router.history.push(hrefOf(setting));
    reveal(setting);
    onOpen();
  };
  return (
    <div className={s.results}>
      <p id={heading} className={s.heading}>
        {sw.results}
      </p>
      <ul aria-labelledby={heading} className={s.list}>
        {found.map((setting) => {
          const where = whereIs(setting);
          return (
            <li key={`${hrefOf(setting)} ${setting.group} ${setting.name}`}>
              <a
                href={hrefOf(setting)}
                className={s.result}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  open(setting);
                }}
              >
                <span className={s.name}>{setting.name}</span>
                <span className={s.where}>{where}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
