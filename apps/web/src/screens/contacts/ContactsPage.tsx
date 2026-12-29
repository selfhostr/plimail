import { ApiError } from '@plimail/client';
import { Button, EmptyState, IconButton, IconSearch } from '@plimail/ui';
import { Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import {
  CannotTellError,
  CreateGoneError,
  CreateRemovedError,
  leavesDoubt,
  NoAnswerError,
} from '../../app/createOnce.ts';
import { useCommand } from '../../palette/bus.ts';
import { LoadError, SkeletonRows } from '../../status/StateViews.tsx';
import { t } from '../../strings.ts';
import { SyncButton } from '../../syncbutton/SyncButton.tsx';
import { IconMore } from '../mail/icons.tsx';
import pop from '../mail/Popover.module.css';
import { ContactForm, type OpenContactForm } from './ContactForm.tsx';
import { contactsHref } from './ContactsNav.tsx';
import s from './ContactsPage.module.css';
import { Detail } from './Detail.tsx';
import d from './Dialogs.module.css';
import { Confirm, Sheet } from './Dialogs.tsx';
import { changedFields, writeFromDetail } from './form.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { AUTO_BOOK, isLocalBook } from './local.ts';
import { MergeDialog } from './MergeDialog.tsx';
import { findDuplicates, type mergePlan } from './merge.ts';
import { displayName, FAVORITES, initials, matches, sections } from './model.ts';
import {
  exportBook,
  newContactCreation,
  saveErrorOf,
  useAllContacts,
  useChangeGroup,
  useContactDetail,
  useCreateContact,
  useDeleteContact,
  useImportContacts,
  useUpdateContact,
} from './queries.ts';
import type { ContactDetail, ContactWriteT } from './routes.ts';
import { useToasts } from './Toasts.tsx';

const c = t.contactsPage;

export type ContactsSearch = { group?: string; book?: string; c?: string; new?: true; import?: true };

type Dialog = 'edit' | 'delete' | 'merge' | 'renameGroup' | 'deleteGroup' | null;

const saveMessage = (err: unknown): string => {
  if (err instanceof CreateRemovedError) {
    const text = err.unsure ? c.saveRemovedUnsure : c.saveRemoved;
    // Why it is refused there tells what to change before the next save.
    return err.cause instanceof ApiError ? `${saveMessage(err.cause)} ${text}` : text;
  }
  if (err instanceof NoAnswerError) return c.saveNoAnswer;
  if (err instanceof CreateGoneError) return c.saveGone;
  if (err instanceof CannotTellError) return c.saveCannotTell;
  const kind = saveErrorOf(err);
  return kind === 'conflict' ? c.saveConflict : kind === 'readOnly' ? c.saveReadOnly : c.saveFailed;
};

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/vcard;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ContactsPage({ search }: { search: ContactsSearch }) {
  const { contacts, books, truncated, isPending, isError, refetch } = useAllContacts();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [groupName, setGroupName] = useState('');
  const [importError, setImportError] = useState(0);
  const [failed, setFailed] = useState<'import' | 'merge' | null>(null);
  const toasts = useToasts();
  const create = useCreateContact();
  const update = useUpdateContact();
  const remove = useDeleteContact();
  const importer = useImportContacts();
  const changeGroup = useChangeGroup();
  const go = (href: string) => router.history.push(href);

  const inBook = search.book ? contacts.filter((x) => x.bookId === search.book) : contacts;
  const inGroup = search.group ? inBook.filter((x) => x.categories.includes(search.group as string)) : inBook;
  const shown = inGroup.filter((x) => matches(x, query));
  const selected = search.c ? contacts.find((x) => x.id === search.c) : undefined;
  const book = selected ? books?.find((b) => b.id === selected.bookId) : undefined;
  const detail = useContactDetail(selected?.id, true);
  // Collected contacts are made by sending mail, not by hand: a new card never goes there. CardDAV books come
  // first, so a new card keeps going to the user's own server when there is one.
  const writableBooks = (books ?? []).filter((b) => !b.readOnly && b.id !== AUTO_BOOK);
  const writable = [
    ...writableBooks.filter((b) => !isLocalBook(b.id)),
    ...writableBooks.filter((b) => isLocalBook(b.id)),
  ];
  const duplicates = findDuplicates(contacts);
  const creating = search.new === true;
  const importing = search.import === true;
  const managedGroup = search.group && search.group !== FAVORITES ? search.group : undefined;
  const keep = {
    ...(search.group ? { group: search.group } : {}),
    ...(search.book ? { book: search.book } : {}),
  };
  // The palette's "Nouveau contact" and "Importer des contacts".
  useCommand('newContact', () => go(contactsHref({ ...keep, new: true })));
  useCommand('importContacts', () => go(contactsHref({ ...keep, import: true })));
  const closeDialog = () => {
    setDialog(null);
    setFailed(null);
  };

  const submitForm = async (write: ContactWriteT, bookId: string, form: OpenContactForm) => {
    // Its write has only what changed: the name may not be in it.
    const edited = dialog === 'edit' ? detail.data : undefined;
    try {
      if (edited) {
        await update.mutateAsync({ id: edited.id, etag: edited.etag, write });
        toasts.push({ text: c.saved });
        if (form.isOpen) closeDialog();
      } else {
        const made = await create.mutateAsync({ creation: form.creation, bookId, write });
        toasts.push({ text: c.created(displayName(made) || c.unnamed) });
        if (form.isOpen) go(contactsHref({ ...keep, c: made.id }));
      }
      return null;
    } catch (err) {
      // Closed meanwhile: there is no form to try again from, and its key ended with it.
      const unsure = edited ? leavesDoubt(err) : form.creation.mayBeThere || err instanceof CreateGoneError;
      const name = write.formattedName?.trim() || (edited && displayName(edited)) || c.unnamed;
      const late = () => {
        if (err instanceof CreateRemovedError)
          return err.unsure ? c.lateRemovedUnsure(name) : c.lateRemoved(name);
        return unsure ? c.lateUnsure(name) : c.lateFailed(name);
      };
      const text = form.isOpen ? saveMessage(err) : late();
      toasts.push({ text, error: true });
      return text;
    }
  };

  const restore = async (card: ContactDetail) => {
    try {
      const creation = newContactCreation();
      const made = await create.mutateAsync({ creation, bookId: card.bookId, write: writeFromDetail(card) });
      toasts.push({ text: c.restored(displayName(card) || c.unnamed) });
      go(contactsHref({ ...keep, c: made.id }));
    } catch {
      toasts.push({ text: c.restoreFailed, error: true });
    }
  };

  const confirmDelete = async () => {
    const card = detail.data;
    // A delete without the etag could remove a card changed elsewhere: the server refuses it, so does the screen.
    if (!card?.etag) return;
    try {
      await remove.mutateAsync({ id: card.id, etag: card.etag });
      closeDialog();
      go(contactsHref(keep));
      toasts.push({
        text: c.deleted(displayName(card) || c.unnamed),
        action: { label: c.undo, run: () => void restore(card) },
      });
    } catch (err) {
      closeDialog();
      toasts.push({ text: saveErrorOf(err) === 'conflict' ? c.saveConflict : c.deleteFailed, error: true });
    }
  };

  const merge = async (plan: ReturnType<typeof mergePlan>) => {
    setFailed(null);
    try {
      await update.mutateAsync({
        id: plan.keep.id,
        etag: plan.keep.etag,
        write: changedFields(plan.keep, plan.write),
      });
      for (const r of plan.remove) {
        if (!r.etag) throw new Error('no etag');
        await remove.mutateAsync({ id: r.id, etag: r.etag });
      }
      toasts.push({ text: c.merged(plan.write.formattedName || c.unnamed) });
    } catch {
      setFailed('merge');
    }
  };

  const runImport = async (vcf: string) => {
    setFailed(null);
    // Only the CardDAV books take a vCard file.
    const remote = writable.filter((b) => !isLocalBook(b.id));
    const target = remote.find((b) => b.id === selected?.bookId) ?? remote[0];
    if (!target) return setFailed('import');
    try {
      const done = await importer.mutateAsync({ bookId: target.id, vcf });
      toasts.push({ text: c.importDone(done.imported, done.skipped, done.failed) });
      go(contactsHref(keep));
    } catch (err) {
      setImportError(err instanceof ApiError ? err.status : 0);
      setFailed('import');
    }
  };

  const runExport = async () => {
    try {
      const parts = await Promise.all((books ?? []).map((b) => exportBook(b.id)));
      const text = parts.join('\n');
      download(text, 'contacts.vcf');
      toasts.push({ text: c.exportDone((text.match(/^BEGIN:VCARD/gim) ?? []).length) });
    } catch {
      toasts.push({ text: c.exportFailed, error: true });
    }
  };

  const changeGroupOf = async (group: string, to: string | null) => {
    const cards = contacts.filter((x) => x.categories.includes(group));
    const { failed: bad } = await changeGroup.mutateAsync({ group, to, cards });
    closeDialog();
    go(contactsHref(to ? { group: to } : {}));
    toasts.push(
      bad ? { text: c.groupFailed, error: true } : { text: to ? c.groupRenamed(to) : c.groupDeleted(group) },
    );
  };

  return (
    <div className={s.page}>
      <h1 className="sr-only">{t.contacts}</h1>
      <section className={s.list} aria-label={c.list}>
        <div className={s.bar}>
          <label className={s.search}>
            <IconSearch />
            <input
              aria-label={c.search}
              placeholder={c.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={s.field}
            />
          </label>
          <div className={s.wide}>
            {duplicates.length > 0 && (
              <Button onPress={() => setDialog('merge')}>{c.duplicates(duplicates.length)}</Button>
            )}
            {managedGroup && !writable.every((b) => b.readOnly) && (
              <>
                <Button
                  onPress={() => {
                    setGroupName(managedGroup);
                    setDialog('renameGroup');
                  }}
                >
                  {c.renameGroup}
                </Button>
                <Button onPress={() => setDialog('deleteGroup')}>{c.deleteGroup}</Button>
              </>
            )}
            <Button onPress={() => go(contactsHref({ ...keep, import: true }))}>{c.import}</Button>
            <Button onPress={() => void runExport()} isDisabled={!books?.length}>
              {c.export}
            </Button>
          </div>
          {/* A narrow list: the same actions in one menu (ContactsPage.module.css swaps them). */}
          <MenuTrigger>
            <IconButton className={s.moreMenu} aria-label={t.messages.more} icon={<IconMore />} />
            <Popover placement="bottom end" className={pop.popover}>
              <Menu
                className={pop.menu}
                aria-label={t.messages.more}
                disabledKeys={books?.length ? [] : ['export']}
                onAction={(key) => {
                  if (key === 'merge') setDialog('merge');
                  if (key === 'renameGroup' && managedGroup) {
                    setGroupName(managedGroup);
                    setDialog('renameGroup');
                  }
                  if (key === 'deleteGroup') setDialog('deleteGroup');
                  if (key === 'import') go(contactsHref({ ...keep, import: true }));
                  if (key === 'export') void runExport();
                }}
              >
                {duplicates.length > 0 && (
                  <MenuItem id="merge" className={pop.item}>
                    {c.duplicates(duplicates.length)}
                  </MenuItem>
                )}
                {managedGroup && !writable.every((b) => b.readOnly) && (
                  <>
                    <MenuItem id="renameGroup" className={pop.item}>
                      {c.renameGroup}
                    </MenuItem>
                    <MenuItem id="deleteGroup" className={pop.item}>
                      {c.deleteGroup}
                    </MenuItem>
                  </>
                )}
                <MenuItem id="import" className={pop.item}>
                  {c.import}
                </MenuItem>
                <MenuItem id="export" className={pop.item}>
                  {c.export}
                </MenuItem>
              </Menu>
            </Popover>
          </MenuTrigger>
          <SyncButton kind="contacts" className={s.sync} />
        </div>
        <div className={`${s.row} ${s.head}`} aria-hidden="true">
          <span />
          <span>{c.name}</span>
          <span>{c.email}</span>
          <span>{c.phone}</span>
          <span>{c.groupsCol}</span>
        </div>
        <div className={s.scroll}>
          {isPending ? (
            <SkeletonRows />
          ) : isError ? (
            <LoadError message={c.error} onRetry={refetch} />
          ) : contacts.length === 0 ? (
            <EmptyState level={2} title={c.none} description={c.noneHint} />
          ) : shown.length === 0 ? (
            <p className={s.note}>{c.noMatch}</p>
          ) : (
            sections(shown).map((sec) => (
              <div key={sec.letter}>
                <p className={s.letter} aria-hidden="true">
                  {sec.letter}
                </p>
                {sec.people.map((p) => (
                  <Link
                    key={p.id}
                    to="/contacts"
                    search={{
                      ...(search.group ? { group: search.group } : {}),
                      ...(search.book ? { book: search.book } : {}),
                      c: p.id,
                    }}
                    className={s.row}
                    data-kb-item
                    data-selected={p.id === selected?.id ? '' : undefined}
                  >
                    <span className={s.av} aria-hidden="true">
                      {initials(displayName(p))}
                    </span>
                    <span className={s.name}>{displayName(p) || c.unnamed}</span>
                    <span className={s.cell}>{p.emails[0]?.value}</span>
                    <span className={s.phone}>{p.phones[0]?.value}</span>
                    <span className={s.chips}>
                      {p.categories
                        .filter((g) => g !== FAVORITES)
                        .map((g) => (
                          <span key={g} className={s.chip}>
                            {g}
                          </span>
                        ))}
                    </span>
                  </Link>
                ))}
              </div>
            ))
          )}
          {truncated && <p className={s.note}>{c.truncated}</p>}
        </div>
      </section>
      {selected && (
        <Detail
          contact={selected}
          readOnly={book?.readOnly ?? false}
          allGroups={[...new Set(contacts.flatMap((x) => x.categories))].filter((g) => g !== FAVORITES)}
          onEdit={() => setDialog('edit')}
          onDelete={() => setDialog('delete')}
          onViewMails={(email) => go(`/mail?q=${encodeURIComponent(`from:${email}`)}`)}
          onClose={() => go(contactsHref(keep))}
        />
      )}
      {creating && !isPending && (
        <ContactForm books={writable} onSubmit={submitForm} onClose={() => go(contactsHref(keep))} />
      )}
      {dialog === 'edit' && detail.data && (
        <ContactForm contact={detail.data} books={writable} onSubmit={submitForm} onClose={closeDialog} />
      )}
      {dialog === 'delete' && selected && (
        <Confirm
          title={c.deleteTitle(displayName(selected) || c.unnamed)}
          body={c.deleteBody}
          confirm={c.delete}
          busy={remove.isPending || !detail.data}
          onConfirm={() => void confirmDelete()}
          onCancel={closeDialog}
        />
      )}
      {dialog === 'deleteGroup' && managedGroup && (
        <Confirm
          title={c.deleteGroupTitle(managedGroup)}
          body={c.deleteGroupBody}
          confirm={c.deleteGroup}
          busy={changeGroup.isPending}
          onConfirm={() => void changeGroupOf(managedGroup, null)}
          onCancel={closeDialog}
        />
      )}
      {dialog === 'renameGroup' && managedGroup && (
        <Sheet title={c.renameGroup} onClose={closeDialog}>
          <form
            className={d.fields}
            onSubmit={(e) => {
              e.preventDefault();
              const clean = groupName.trim();
              if (clean && clean !== managedGroup) void changeGroupOf(managedGroup, clean);
              else closeDialog();
            }}
          >
            <label className={d.label}>
              {c.renameGroupName}
              <input
                className={d.input}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: the dialog opens on the user's press of "Renommer"
                autoFocus
              />
            </label>
            <div className={d.actions}>
              <Button onPress={closeDialog}>{c.form.cancel}</Button>
              <Button variant="primary" type="submit" isDisabled={changeGroup.isPending}>
                {c.form.save}
              </Button>
            </div>
          </form>
        </Sheet>
      )}
      {dialog === 'merge' && (
        <MergeDialog
          sets={duplicates}
          busy={update.isPending || remove.isPending}
          readOnly={(set) => books?.find((b) => b.id === set.contacts[0]?.bookId)?.readOnly ?? true}
          error={failed === 'merge'}
          onMerge={(plan) => void merge(plan)}
          onClose={closeDialog}
        />
      )}
      {importing && (
        <ImportDialog
          busy={importer.isPending}
          error={failed === 'import' ? importError : null}
          onImport={(vcf) => void runImport(vcf)}
          onClose={() => {
            setFailed(null);
            go(contactsHref(keep));
          }}
        />
      )}
    </div>
  );
}
