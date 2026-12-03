import { route } from '@plimail/client';
import { PLIMAIL_SIEVE_SCRIPT } from '@plimail/contract';
import { IconChevronDown, IconChevronUp, IconClose } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, useAccounts, useFolders } from '../../app/api.ts';
import { Select, Toggle } from '../Controls.tsx';
import f from '../Fields.module.css';
import {
  AreaField,
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  IconButton,
  kit,
  List,
  Loading,
  Note,
  PrimaryButton,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Rules.module.css';
import {
  type ActDraft,
  actionKindsFor,
  type CondDraft,
  emptyCondition,
  emptyFilter,
  type FilterDraft,
  filterProblem,
  filterSummary,
  fromDraft,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  SF_FIELDS,
  SF_SIZE_OPS,
  SF_TEXT_OPS,
  type SfAction,
  type SfField,
  type SfUnit,
  type SieveFilterT,
  toDraft,
} from './serverFilterModel.ts';
import {
  loadErrorText,
  reasonText,
  type SieveSupported,
  sieveErrorText,
  useSieveSave,
  type useSieveStatus,
} from './sieveApi.tsx';
import { rt } from './strings.ts';

/** What the server filters show for the picked account: not supported, rules, or a script Plimail did not write. */
export function ServerFiltersBody({
  accountId,
  query,
}: {
  accountId: string;
  query: ReturnType<typeof useSieveStatus>;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorText>{loadErrorText(query.error)}</ErrorText>;
  const status = query.data;
  if (!status.supported) {
    return (
      <>
        <Status tone="warn">{rt.notSupported}</Status>
        <Note>{reasonText(status.reason)}</Note>
      </>
    );
  }
  // null: the script was edited by hand, shown read only. Absent: a server from before the full filters.
  const filters = status.plimail.filters;
  return (
    <>
      {status.otherActive && status.canInclude !== false && (
        <Note>{rt.otherActiveInfo(status.otherActive)}</Note>
      )}
      {filters ? (
        <FilterEditor key={accountId} accountId={accountId} status={status} filters={filters} />
      ) : filters === null ? (
        <UnmanagedScript key={accountId} accountId={accountId} status={status} />
      ) : (
        <Note>{rt.sf.unavailableUpdate}</Note>
      )}
      <OtherScripts status={status} />
    </>
  );
}

type Dialog = { kind: 'new' } | { kind: 'edit'; index: number } | { kind: 'remove'; index: number } | null;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Every filter of Plimail's script: created, edited, reordered, turned on or off and removed here, then saved
 * together (each save is a login on the mail server). The reply of the Répondeur page stays in the script as it is.
 */
function FilterEditor({
  accountId,
  status,
  filters: stored,
}: {
  accountId: string;
  status: SieveSupported;
  filters: SieveFilterT[];
}) {
  const accounts = useAccounts();
  const account = accounts.data?.find((a) => a.id === accountId);
  const own = [account?.email_address, account?.auth_user].filter((a): a is string => !!a);
  const [list, setList] = useState<SieveFilterT[]>(stored);
  const [dialog, setDialog] = useState<Dialog>(null);
  // the server list the editor started from and its revision (what a save says it edited), and whether the
  // next list is the answer to our own save or to a stale one
  const base = useRef(stored);
  const baseRevision = useRef(status.plimail.revision);
  const take = useRef(false);
  const revisionNow = status.plimail.revision;
  const [reload, setReload] = useState(0);
  useEffect(() => {
    void reload;
    const changed = !same(stored, base.current) || revisionNow !== baseRevision.current;
    if (!take.current && !changed) return;
    // a new list from the server: taken after our own save or a stale one, or when nothing was changed here
    if (take.current || same(list, base.current)) {
      setList(stored);
      base.current = stored;
      baseRevision.current = revisionNow;
    }
    take.current = false;
  }, [stored, list, revisionNow, reload]);
  const writable = status.writable !== false;
  const dirty = !same(list, base.current);
  const saver = useSieveSave(
    accountId,
    status,
    (flags) =>
      api.call(route('sieve.saveFilters'), {
        params: { accountId },
        body: {
          filters: list,
          ...(baseRevision.current ? { revision: baseRevision.current } : {}),
          ...flags,
        },
      }),
    {
      canOverwrite: false,
      onSaved: () => {
        take.current = true;
      },
      // the filters changed elsewhere: the server's list replaces this one, and the error says so
      onStale: () => {
        take.current = true;
        setReload((n) => n + 1);
      },
    },
  );

  const move = (index: number, by: -1 | 1) =>
    setList((l) => {
      const next = [...l];
      const a = next[index];
      const b = next[index + by];
      if (!a || !b) return l;
      next[index] = b;
      next[index + by] = a;
      return next;
    });
  const toggle = (index: number, on: boolean) =>
    setList((l) =>
      l.map((f, i) => {
        if (i !== index) return f;
        const { enabled: _, ...rest } = f;
        return on ? rest : { ...rest, enabled: false as const };
      }),
    );
  const current = dialog?.kind === 'edit' || dialog?.kind === 'remove' ? list[dialog.index] : undefined;

  return (
    <>
      {!writable && <Note>{rt.sf.readOnly}</Note>}
      {list.length === 0 ? (
        <Empty>{rt.noFilters}</Empty>
      ) : (
        <List label={rt.filtersList}>
          {list.map((f, i) => {
            const name = f.name || rt.sf.unnamed;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: filters have no id; the order is the identity
              <li key={i}>
                <Row label={name} hint={filterSummary(f)}>
                  {writable ? (
                    <>
                      <Toggle
                        aria-label={rt.sf.enable(name)}
                        checked={f.enabled !== false}
                        onChange={(on) => toggle(i, on)}
                      />
                      <IconButton
                        aria-label={rt.sf.up(name)}
                        isDisabled={i === 0}
                        onPress={() => move(i, -1)}
                        icon={<IconChevronUp size="sm" />}
                      />
                      <IconButton
                        aria-label={rt.sf.down(name)}
                        isDisabled={i === list.length - 1}
                        onPress={() => move(i, 1)}
                        icon={<IconChevronDown size="sm" />}
                      />
                      <RowMenu
                        label={rt.sf.menu(name)}
                        actions={[
                          {
                            id: 'edit',
                            label: k.edit,
                            onAction: () => setDialog({ kind: 'edit', index: i }),
                          },
                          {
                            id: 'remove',
                            label: k.remove,
                            danger: true,
                            onAction: () => setDialog({ kind: 'remove', index: i }),
                          },
                        ]}
                      />
                    </>
                  ) : (
                    f.enabled === false && <Status tone="muted">{rt.sf.off}</Status>
                  )}
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {writable && (
        <div className={s.actions}>
          <TextButton onPress={() => setDialog({ kind: 'new' })}>{rt.newFilter}</TextButton>
          {dirty && <TextButton onPress={() => setList(base.current)}>{rt.sf.discardChanges}</TextButton>}
          <PrimaryButton onPress={saver.start} isDisabled={!dirty || saver.pending}>
            {saver.pending ? k.pending : rt.saveFilters}
          </PrimaryButton>
        </div>
      )}
      {dirty && !saver.pending && <p className={s.status}>{rt.sf.unsaved}</p>}
      {saver.error && <ErrorText>{saver.error}</ErrorText>}
      {saver.notice && !dirty && <p className={s.status}>{saver.notice}</p>}
      {saver.dialog}
      {status.plimail.vacation && <Note>{rt.sf.vacationKept}</Note>}
      {(dialog?.kind === 'new' || (dialog?.kind === 'edit' && current)) && (
        <FilterForm
          accountId={accountId}
          own={own}
          {...(dialog.kind === 'edit' && current ? { initial: current } : {})}
          onClose={() => setDialog(null)}
          onSave={(f) => {
            setList((l) =>
              dialog.kind === 'edit' ? l.map((x, i) => (i === dialog.index ? f : x)) : [...l, f],
            );
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'remove' && current && (
        <ConfirmDialog
          open
          title={rt.filterRemoveTitle}
          body={rt.filterRemoveBody}
          confirmLabel={rt.filterRemove}
          onConfirm={() => {
            const index = dialog.index;
            setList((l) => l.filter((_, i) => i !== index));
            setDialog(null);
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </>
  );
}

function FilterForm({
  accountId,
  own,
  initial,
  onSave,
  onClose,
}: {
  accountId: string;
  own: readonly string[];
  initial?: SieveFilterT;
  onSave: (filter: SieveFilterT) => void;
  onClose: () => void;
}) {
  const [d, setD] = useState<FilterDraft>(initial ? toDraft(initial) : emptyFilter());
  const [error, setError] = useState<string | null>(null);
  const folders = useFolders(accountId, true);
  const folderOptions = [
    { value: '', label: rt.pickFolder },
    ...[...(folders.data ?? [])]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((x) => ({ value: x.path, label: x.path })),
  ];
  const patch = (p: Partial<FilterDraft>) => {
    setError(null);
    setD((x) => ({ ...x, ...p }));
  };
  const setCond = (i: number, p: Partial<CondDraft>) =>
    patch({ conditions: d.conditions.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const setAct = (i: number, p: Partial<ActDraft>) =>
    patch({ actions: d.actions.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  const submit = () => {
    const p = filterProblem(d, own);
    if (p) setError(p);
    else onSave(fromDraft(d));
  };
  const kinds = new Set(d.actions.map((a) => a.kind));

  return (
    <FormDialog
      open
      title={initial ? rt.filterTitleEdit : rt.filterTitleNew}
      submitLabel={initial ? k.save : k.add}
      error={error}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className={`${f.page} ${s.dialogBody}`}>
        <Field
          label={rt.name}
          value={d.name}
          onChange={(name) => patch({ name })}
          placeholder={rt.sf.namePlaceholder}
          autoFocus
        />
        <fieldset className={s.plain}>
          <legend className={s.sub}>{rt.conditions}</legend>
          <div className={s.line}>
            <Select
              aria-label={rt.logic}
              value={d.logic}
              options={[
                { value: 'all', label: rt.logicAll },
                { value: 'any', label: rt.logicAny },
              ]}
              onChange={(logic) => patch({ logic })}
            />
          </div>
          {d.conditions.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: conditions have no id; rows are only added or removed
            <div key={i} className={s.line}>
              <Select
                aria-label={rt.conditionField(i + 1)}
                value={c.field}
                options={SF_FIELDS.map((x) => ({ value: x, label: rt.sf.fields[x] ?? x }))}
                onChange={(field: SfField) =>
                  setCond(i, {
                    field,
                    operator: field === 'size' ? 'over' : c.field === 'size' ? 'contains' : c.operator,
                    value: field === 'size' || c.field === 'size' ? '' : c.value,
                  })
                }
              />
              {c.field === 'header' && (
                <input
                  className={`${kit.input} ${s.grow}`}
                  aria-label={rt.conditionHeader(i + 1)}
                  placeholder={rt.headerPlaceholder}
                  value={c.headerName}
                  onChange={(e) => setCond(i, { headerName: e.target.value })}
                />
              )}
              <Select
                aria-label={rt.conditionOperator(i + 1)}
                value={c.operator}
                options={
                  c.field === 'size'
                    ? SF_SIZE_OPS.map((x) => ({ value: x as string, label: rt.sf.sizeOps[x] ?? x }))
                    : SF_TEXT_OPS.map((x) => ({ value: x as string, label: rt.operators[x] }))
                }
                onChange={(operator) => setCond(i, { operator })}
              />
              <input
                className={`${kit.input} ${s.grow}`}
                aria-label={rt.conditionValue(i + 1)}
                placeholder={c.field === 'size' ? '500' : rt.valuePlaceholder}
                inputMode={c.field === 'size' ? 'numeric' : undefined}
                value={c.value}
                onChange={(e) => setCond(i, { value: e.target.value })}
              />
              {c.field === 'size' && (
                <Select
                  aria-label={rt.sf.sizeUnit(i + 1)}
                  value={c.unit}
                  options={(['K', 'M', ''] as const).map((x) => ({
                    value: x as SfUnit,
                    label: rt.sf.units[x] ?? x,
                  }))}
                  onChange={(unit) => setCond(i, { unit })}
                />
              )}
              <IconButton
                aria-label={rt.removeCondition(i + 1)}
                icon={<IconClose size="sm" />}
                isDisabled={d.conditions.length === 1}
                onPress={() => patch({ conditions: d.conditions.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          <div>
            <TextButton
              isDisabled={d.conditions.length >= MAX_CONDITIONS}
              onPress={() => patch({ conditions: [...d.conditions, emptyCondition()] })}
            >
              {rt.addCondition}
            </TextButton>
          </div>
        </fieldset>

        <fieldset className={s.plain}>
          <legend className={s.sub}>{rt.actions}</legend>
          {d.actions.map((a, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: actions have no id; rows are only added or removed
            <div key={i} className={s.line}>
              <Select
                aria-label={rt.actionType(i + 1)}
                value={a.kind}
                options={actionKindsFor(d.actions, i).map((x) => ({
                  value: x,
                  label: rt.sf.actions[x] ?? x,
                }))}
                onChange={(kind: SfAction) =>
                  setAct(i, {
                    kind,
                    value:
                      (kind === 'forward' || kind === 'redirect') &&
                      (a.kind === 'forward' || a.kind === 'redirect')
                        ? a.value
                        : '',
                  })
                }
              />
              {a.kind === 'move' && (
                <Select
                  aria-label={rt.actionValue(i + 1)}
                  value={a.value}
                  options={
                    a.value && !folderOptions.some((o) => o.value === a.value)
                      ? [...folderOptions, { value: a.value, label: a.value }]
                      : folderOptions
                  }
                  onChange={(value) => setAct(i, { value })}
                />
              )}
              {(a.kind === 'forward' || a.kind === 'redirect') && (
                <input
                  className={`${kit.input} ${s.grow}`}
                  type="email"
                  aria-label={rt.actionValue(i + 1)}
                  placeholder={rt.forwardTo}
                  value={a.value}
                  onChange={(e) => setAct(i, { value: e.target.value })}
                />
              )}
              {a.kind === 'keyword' && <span className={s.grow}>{a.value}</span>}
              <IconButton
                aria-label={rt.removeAction(i + 1)}
                icon={<IconClose size="sm" />}
                isDisabled={d.actions.length === 1}
                onPress={() => patch({ actions: d.actions.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          <div>
            <TextButton
              isDisabled={d.actions.length >= MAX_ACTIONS || actionKindsFor(d.actions, -1).length === 0}
              onPress={() => {
                const kind = actionKindsFor(d.actions, -1)[0];
                if (kind) patch({ actions: [...d.actions, { kind, value: '' }] });
              }}
            >
              {rt.addAction}
            </TextButton>
          </div>
          {kinds.has('discard') && <Status tone="warn">{rt.sf.discardWarn}</Status>}
          {kinds.has('redirect') && <Status tone="warn">{rt.sf.redirectWarn}</Status>}
          {kinds.has('forward') && !kinds.has('redirect') && <Note>{rt.sf.forwardNote}</Note>}
        </fieldset>

        <Check label={rt.sf.stop} checked={d.stop} onChange={(stop) => patch({ stop })} />
        <Check label={rt.sf.enabled} checked={d.enabled} onChange={(enabled) => patch({ enabled })} />
      </div>
    </FormDialog>
  );
}

/** The other scripts on the server, as they are: Plimail never changes them (besides one include line). */
function OtherScripts({ status }: { status: SieveSupported }) {
  const others = status.scripts.filter((x) => x.name !== PLIMAIL_SIEVE_SCRIPT);
  if (others.length === 0) return null;
  return (
    <Note>
      {rt.sf.otherScripts} :{' '}
      {others.map((x) => `${x.name} (${x.active ? rt.sf.active : rt.sf.inactive})`).join(', ')}.{' '}
      {rt.sf.otherScriptsHint}
    </Note>
  );
}

/** A script Plimail did not write (or that was edited by hand): shown as it is, editable only as raw text. */
function UnmanagedScript({ accountId, status }: { accountId: string; status: SieveSupported }) {
  const content = status.plimail.content ?? '';
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(content);
  const [checked, setChecked] = useState<{ ok: boolean; text: string } | null>(null);
  const check = useMutation({
    mutationFn: () => api.call(route('sieve.check'), { params: { accountId }, body: { content: text } }),
    onMutate: () => setChecked(null),
    onSuccess: (out) =>
      setChecked({ ok: true, text: out.warnings ? rt.scriptWarn(out.warnings) : rt.scriptOk }),
    onError: (err) => setChecked({ ok: false, text: sieveErrorText(err) }),
  });
  const saver = useSieveSave(accountId, status, (flags) =>
    api.call(route('sieve.saveScript'), {
      params: { accountId, name: PLIMAIL_SIEVE_SCRIPT },
      body: { content: text, activate: true, ...flags },
    }),
  );
  return (
    <>
      <Note>{rt.unmanaged}</Note>
      <textarea
        readOnly
        className={`${kit.textarea} ${kit.mono}`}
        aria-label={rt.scriptLabel}
        rows={Math.min(14, content.split('\n').length + 1)}
        value={content}
      />
      {!editing ? (
        <div className={s.actions}>
          <TextButton onPress={() => setEditing(true)}>{rt.scriptEdit}</TextButton>
        </div>
      ) : (
        <div className={s.fieldGrid}>
          <AreaField
            label={rt.scriptEditor}
            value={text}
            onChange={(v) => {
              setChecked(null);
              setText(v);
            }}
            rows={12}
            mono
          />
          <div className={s.actions}>
            <TextButton onPress={() => check.mutate()} isDisabled={check.isPending || !text.trim()}>
              {rt.scriptCheck}
            </TextButton>
            <PrimaryButton onPress={saver.start} isDisabled={saver.pending || !text.trim()}>
              {saver.pending ? k.pending : rt.scriptSave}
            </PrimaryButton>
            <TextButton onPress={() => setEditing(false)}>{rt.scriptClose}</TextButton>
          </div>
          {checked &&
            (checked.ok ? <p className={s.status}>{checked.text}</p> : <ErrorText>{checked.text}</ErrorText>)}
          {saver.error && <ErrorText>{saver.error}</ErrorText>}
          {saver.notice && <p className={s.status}>{saver.notice}</p>}
          {saver.dialog}
        </div>
      )}
    </>
  );
}
