import {
  Button,
  IconButton,
  IconCalendar,
  IconClose,
  IconContacts,
  IconMail,
  IconSearch,
  IconStar,
} from '@plimail/ui';
import { useState } from 'react';
import { Frame } from '../chat/decorations/Decoration.tsx';
import { locale } from '../../i18n/core.ts';
import { t } from '../../strings.ts';
import s from './Detail.module.css';
import { displayName, FAVORITES, initials, isFavorite } from './model.ts';
import { saveErrorOf, useContactDetail, useLocalGroups, useSetGroups } from './queries.ts';
import type { Contact } from './routes.ts';

const c = t.contactsPage;

const phoneIcon = (
  <svg
    viewBox="0 0 24 24"
    width={18}
    height={18}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
  </svg>
);

/** `--MM-DD` (no year) or `YYYY-MM-DD`, as a French date. */
export function birthdayText(v: string): string {
  const m = /^(?:(\d{4})|-)-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return v;
  const date = new Date(Date.UTC(m[1] ? Number(m[1]) : 2000, Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat(locale(), {
    day: 'numeric',
    month: 'long',
    ...(m[1] ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(date);
}

/** The card of the selected contact: its fields, its groups (edited under the card's etag) and what to do with it. */
export function Detail({
  contact,
  readOnly,
  allGroups,
  onEdit,
  onDelete,
  onViewMails,
  onClose,
}: {
  contact: Contact;
  readOnly: boolean;
  allGroups: string[];
  onEdit: () => void;
  onDelete: () => void;
  onViewMails: (email: string) => void;
  onClose: () => void;
}) {
  const detail = useContactDetail(contact.id, true);
  const save = useSetGroups();
  const local = useLocalGroups();
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');

  const name = displayName(contact) || c.unnamed;
  const email = contact.emails[0]?.value;
  const phone = contact.phones[0]?.value;
  const extra = detail.data;
  const photo = extra?.photo ?? null;
  const set = (categories: string[]) => save.mutate({ contact, categories });
  const options = [...new Set([...allGroups, ...local.groups])].filter(
    (g) => !contact.categories.includes(g),
  );
  const add = () => {
    const clean = value.trim();
    if (clean && !contact.categories.includes(clean)) set([...contact.categories, clean]);
    setValue('');
    setAdding(false);
  };
  const error = save.isError ? saveErrorOf(save.error) : null;

  return (
    <aside aria-label={c.detail} className={s.aside}>
      <IconButton
        size="sm"
        className={s.close}
        aria-label={c.closeDetail}
        icon={<IconClose size="sm" />}
        onPress={onClose}
      />
      <div className={s.head}>
        {photo ? (
          <img src={photo} alt="" className={s.photo} />
        ) : (
          <Frame address={email} size={72}>
            <span className={s.avatar} aria-hidden="true">
              {initials(name)}
            </span>
          </Frame>
        )}
        <h2 className={s.name}>{name}</h2>
        {contact.organization && <span className={s.org}>{contact.organization}</span>}
        <div className={s.actions}>
          {email && (
            // A mailto: link: Écrire opens prefilled in the app (compose intercepts it), and a mail client elsewhere.
            <a className={s.action} href={`mailto:${email}`} aria-label={c.writeTo}>
              <IconMail />
            </a>
          )}
          {email && (
            <button
              type="button"
              className={s.action}
              aria-label={c.viewMails}
              onClick={() => onViewMails(email)}
            >
              <IconSearch />
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              className={s.action}
              aria-label={isFavorite(contact) ? c.unfavorite : c.favorite}
              aria-pressed={isFavorite(contact)}
              disabled={save.isPending}
              onClick={() =>
                set(
                  isFavorite(contact)
                    ? contact.categories.filter((g) => g !== FAVORITES)
                    : [...contact.categories, FAVORITES],
                )
              }
            >
              <IconStar />
            </button>
          )}
          {phone && (
            <a className={s.action} href={`tel:${phone.replace(/\s/g, '')}`} aria-label={c.call}>
              {phoneIcon}
            </a>
          )}
          <a className={s.action} href="/calendar" aria-label={c.schedule}>
            <IconCalendar />
          </a>
        </div>
        {!readOnly && (
          <div className={s.actions}>
            <Button onPress={onEdit}>{c.edit}</Button>
            <Button onPress={onDelete}>{c.delete}</Button>
          </div>
        )}
      </div>
      <div className={s.fields}>
        {contact.emails.length > 0 && (
          <div className={s.field}>
            <span className={s.label}>{c.email}</span>
            {contact.emails.map((e) => (
              <span key={e.value}>{e.value}</span>
            ))}
          </div>
        )}
        {contact.phones.length > 0 && (
          <div className={s.field}>
            <span className={s.label}>{c.phone}</span>
            {contact.phones.map((p) => (
              <span key={p.value}>{p.value}</span>
            ))}
          </div>
        )}
        {extra?.addresses.map((a) => (
          <div key={`${a.street}${a.city}`} className={s.field}>
            <span className={s.label}>{c.address}</span>
            {a.street && <span>{a.street}</span>}
            <span>{[a.postalCode, a.city].filter(Boolean).join(' ')}</span>
            {a.country && <span>{a.country}</span>}
          </div>
        ))}
        {extra?.birthday && (
          <div className={s.field}>
            <span className={s.label}>{c.birthday}</span>
            <span>{birthdayText(extra.birthday)}</span>
          </div>
        )}
        {extra?.note && (
          <div className={s.field}>
            <span className={s.label}>{c.notes}</span>
            <span className={s.note}>{extra.note}</span>
          </div>
        )}
        <div className={s.field}>
          <span className={s.label}>{c.groupsCol}</span>
          <span className={s.chips}>
            {contact.categories
              .filter((g) => g !== FAVORITES)
              .map((g) => (
                <span key={g} className={s.chip}>
                  {g}
                  {!readOnly && (
                    <button
                      type="button"
                      className={s.x}
                      aria-label={c.removeFromGroup(g)}
                      disabled={save.isPending}
                      onClick={() => set(contact.categories.filter((x) => x !== g))}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            {!readOnly &&
              (adding ? (
                <span className={s.chip}>
                  <input
                    // biome-ignore lint/a11y/noAutofocus: the field opens on the user's press of "+ Groupe"
                    autoFocus
                    aria-label={c.addGroupName}
                    list="contact-groups"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') add();
                      if (e.key === 'Escape') setAdding(false);
                    }}
                    onBlur={add}
                    className={s.addInput}
                  />
                  <datalist id="contact-groups">
                    {options.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </span>
              ) : (
                <button type="button" className={`${s.chip} ${s.dashed}`} onClick={() => setAdding(true)}>
                  {c.addGroup}
                </button>
              ))}
          </span>
          {error && (
            <span role="alert" className={s.error}>
              {error === 'conflict' ? c.saveConflict : error === 'readOnly' ? c.saveReadOnly : c.saveFailed}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
