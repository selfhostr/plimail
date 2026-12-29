import { Button } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import s from './Dialogs.module.css';
import { Sheet } from './Dialogs.tsx';
import { emptyForm, type FormState, formOf, isSavable, type Line, writeOf } from './form.ts';
import { initials } from './model.ts';
import { type ContactCreation, newContactCreation } from './queries.ts';
import type { AddressBookT, ContactDetail, ContactWriteT } from './routes.ts';

const f = t.contactsPage.form;
/** The server takes at most 524 288 characters of base64, that is 393 216 bytes of image. */
const MAX_PHOTO = 384 * 1024;
const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function Lines({
  legend,
  lines,
  add,
  onChange,
  types,
  kind,
}: {
  legend: string;
  lines: Line[];
  add: string;
  onChange: (lines: Line[]) => void;
  types: string[];
  kind: 'email' | 'tel';
}) {
  return (
    <fieldset className={s.group}>
      <legend className={s.legend}>{legend}</legend>
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no identity but their place
        <div key={i} className={s.line}>
          <input
            className={s.input}
            type={kind}
            aria-label={`${legend} ${i + 1}`}
            value={l.value}
            onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <select
            className={s.input}
            aria-label={`${f.label} ${legend.toLowerCase()} ${i + 1}`}
            value={l.type}
            onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))}
          >
            {types.map((ty) => (
              <option key={ty} value={ty}>
                {f.types[ty]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={s.add}
            aria-label={`${f.remove} (${legend} ${i + 1})`}
            onClick={() =>
              onChange(lines.length > 1 ? lines.filter((_, j) => j !== i) : [{ ...l, value: '' }])
            }
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className={s.add}
        onClick={() => onChange([...lines, { value: '', type: types[0] ?? 'other' }])}
      >
        {add}
      </button>
    </fieldset>
  );
}

/** One opening of the form: the end of its save closes no other, and leads nowhere once it is closed. */
export type OpenContactForm = { isOpen: boolean; creation: ContactCreation };

/** Creates a card (no `contact`) or edits one: every field of the vCard the list does not show. */
export function ContactForm({
  contact,
  books,
  onSubmit,
  onClose,
}: {
  contact?: ContactDetail;
  /** The books a card can be written to. Only a creation chooses one. */
  books: AddressBookT[];
  /** Resolves with what to say when it failed. */
  onSubmit: (write: ContactWriteT, bookId: string, form: OpenContactForm) => Promise<string | null>;
  onClose: () => void;
}) {
  const [state, setState] = useState<FormState>(() => (contact ? formOf(contact) : emptyForm()));
  const [bookId, setBookId] = useState(contact?.bookId ?? books[0]?.id ?? '');
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form] = useState<OpenContactForm>(() => ({ isOpen: true, creation: newContactCreation() }));
  useEffect(() => {
    form.isOpen = true;
    form.creation.resume();
    return () => {
      form.isOpen = false;
      form.creation.stop();
    };
  }, [form]);
  const file = useRef<HTMLInputElement>(null);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setState((old) => ({ ...old, [key]: value }));
  const name = [state.given, state.family].filter(Boolean).join(' ') || state.organization;

  const pickPhoto = (picked: File | undefined) => {
    if (!picked) return;
    if (!PHOTO_TYPES.includes(picked.type)) return setPhotoError(f.photoNotImage);
    if (picked.size > MAX_PHOTO) return setPhotoError(f.photoTooBig);
    const reader = new FileReader();
    reader.onload = () => {
      setPhotoError(null);
      if (typeof reader.result === 'string') set('photo', reader.result);
    };
    reader.readAsDataURL(picked);
  };

  const submit = async () => {
    setTried(true);
    if (!isSavable(state) || busy) return;
    setBusy(true);
    setError(null);
    setError(await onSubmit(writeOf(state, contact), bookId, form));
    setBusy(false);
  };
  const field = (label: string, key: 'given' | 'family' | 'organization') => (
    <label className={s.label}>
      {label}
      <input className={s.input} value={state[key]} onChange={(e) => set(key, e.target.value)} />
    </label>
  );
  const addr = (label: string, key: keyof FormState['address']) => (
    <label className={s.label}>
      {label}
      <input
        className={s.input}
        value={state.address[key]}
        onChange={(e) => set('address', { ...state.address, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <Sheet title={contact ? f.editTitle : f.newTitle} onClose={onClose} wide>
      <form
        className={s.fields}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className={s.photoRow}>
          {state.photo ? (
            <img src={state.photo} alt="" className={s.preview} />
          ) : (
            <span className={s.preview} aria-hidden="true">
              {initials(name)}
            </span>
          )}
          <input
            ref={file}
            type="file"
            accept={PHOTO_TYPES.join(',')}
            hidden
            aria-label={f.photo}
            onChange={(e) => pickPhoto(e.target.files?.[0])}
          />
          <Button onPress={() => file.current?.click()}>{f.choosePhoto}</Button>
          {state.photo && <Button onPress={() => set('photo', null)}>{f.removePhoto}</Button>}
        </div>
        {photoError && (
          <p role="alert" className={s.error}>
            {photoError}
          </p>
        )}
        <div className={s.row}>
          {field(f.firstName, 'given')}
          {field(f.lastName, 'family')}
        </div>
        {field(f.organization, 'organization')}
        <Lines
          legend={f.emails}
          kind="email"
          lines={state.emails}
          add={f.addEmail}
          types={['work', 'home', 'other']}
          onChange={(v) => set('emails', v)}
        />
        <Lines
          legend={f.phones}
          kind="tel"
          lines={state.phones}
          add={f.addPhone}
          types={['cell', 'work', 'home', 'other']}
          onChange={(v) => set('phones', v)}
        />
        <fieldset className={s.group}>
          <legend className={s.legend}>{f.address}</legend>
          {addr(f.street, 'street')}
          <div className={s.row}>
            {addr(f.postalCode, 'postalCode')}
            {addr(f.city, 'city')}
          </div>
          {addr(f.country, 'country')}
        </fieldset>
        <label className={s.label}>
          {f.birthday}
          <input
            className={s.input}
            type="date"
            value={/^\d{4}-\d{2}-\d{2}$/.test(state.birthday) ? state.birthday : ''}
            onChange={(e) => set('birthday', e.target.value)}
          />
        </label>
        <label className={s.label}>
          {f.notes}
          <textarea
            className={s.input}
            rows={3}
            value={state.note}
            onChange={(e) => set('note', e.target.value)}
          />
        </label>
        {!contact && books.length > 1 && (
          <label className={s.label}>
            {f.book}
            <select className={s.input} value={bookId} onChange={(e) => setBookId(e.target.value)}>
              {books.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.accountName} · {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {tried && !isSavable(state) && (
          <p role="alert" className={s.error}>
            {f.needName}
          </p>
        )}
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
        <div className={s.actions}>
          <Button onPress={onClose}>{f.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={busy}>
            {contact ? f.save : f.create}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
