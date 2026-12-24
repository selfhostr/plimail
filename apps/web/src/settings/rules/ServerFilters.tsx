import { route } from '@plimail/client';
import { PLIMAIL_SIEVE_SCRIPT } from '@plimail/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useFolders } from '../../app/api.ts';
import { Select } from '../Controls.tsx';
import {
  AreaField,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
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
  loadErrorText,
  reasonText,
  type SieveRuleT,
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
  const other = status.active && status.active !== PLIMAIL_SIEVE_SCRIPT ? status.active : null;
  const unmanaged = status.plimail.exists && !status.plimail.managed;
  return (
    <>
      {status.otherActive && status.canInclude !== false && (
        <Note>{rt.otherActiveInfo(status.otherActive)}</Note>
      )}
      {other && status.placement === 'included' && <Note>{rt.alsoActiveInfo(other)}</Note>}
      {other && <OtherScript key={`${accountId}/${other}`} accountId={accountId} name={other} />}
      {unmanaged ? (
        <UnmanagedScript key={accountId} accountId={accountId} status={status} />
      ) : (
        <FilterEditor key={accountId} accountId={accountId} status={status} />
      )}
    </>
  );
}

/** The active script Plimail did not write, on demand: a redirect in it must not be out of the user's sight. */
function OtherScript({ accountId, name }: { accountId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const script = useQuery({
    queryKey: ['sieve.script', { accountId, name }],
    queryFn: ({ signal }) => api.call(route('sieve.getScript'), { params: { accountId, name } }, { signal }),
    enabled: open,
  });
  if (!open) {
    return (
      <div className={s.actions}>
        <TextButton onPress={() => setOpen(true)}>{rt.otherScriptShow}</TextButton>
      </div>
    );
  }
  if (script.isPending) return <Loading />;
  if (script.isError) return <ErrorText>{sieveErrorText(script.error)}</ErrorText>;
  return (
    <textarea
      readOnly
      className={`${kit.textarea} ${kit.mono}`}
      aria-label={rt.otherScriptLabel(name)}
      rows={Math.min(14, script.data.content.split('\n').length + 1)}
      value={script.data.content}
    />
  );
}

function ruleLabel(r: SieveRuleT): string {
  return rt.filterSummary(rt.filterFields[r.field] ?? r.field, r.contains);
}

function actionLabel(r: SieveRuleT): string {
  const base = rt.filterActions[r.action] ?? r.action;
  if (r.action === 'move') return `${base} : ${r.folder ?? ''}`;
  if (r.action === 'redirect') return `${base} : ${r.address ?? ''}`;
  return base;
}

function FilterEditor({ accountId, status }: { accountId: string; status: SieveSupported }) {
  const [rules, setRules] = useState<SieveRuleT[]>(status.plimail.rules);
  const [form, setForm] = useState<{ index: number | null } | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const dirty = JSON.stringify(rules) !== JSON.stringify(status.plimail.rules);
  const saver = useSieveSave(accountId, status, (flags) =>
    api.call(route('sieve.saveRules'), { params: { accountId }, body: { rules, ...flags } }),
  );
  const removeIndex = removing;

  return (
    <>
      {rules.length === 0 ? (
        <Empty>{rt.noFilters}</Empty>
      ) : (
        <List label={rt.filtersList}>
          {rules.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: filters have no id; the order is the identity
            <li key={i}>
              <Row label={ruleLabel(r)} hint={actionLabel(r)}>
                <RowMenu
                  label={k.more(ruleLabel(r))}
                  actions={[
                    { id: 'edit', label: k.edit, onAction: () => setForm({ index: i }) },
                    { id: 'remove', label: k.remove, danger: true, onAction: () => setRemoving(i) },
                  ]}
                />
              </Row>
            </li>
          ))}
        </List>
      )}
      <div className={s.actions}>
        <TextButton onPress={() => setForm({ index: null })}>{rt.newFilter}</TextButton>
        <PrimaryButton onPress={saver.start} isDisabled={!dirty || saver.pending}>
          {saver.pending ? k.pending : rt.saveFilters}
        </PrimaryButton>
      </div>
      {saver.error && <ErrorText>{saver.error}</ErrorText>}
      {saver.notice && !dirty && <p className={s.status}>{saver.notice}</p>}
      {saver.dialog}
      {form && (
        <FilterForm
          accountId={accountId}
          {...(form.index !== null && rules[form.index] ? { initial: rules[form.index] } : {})}
          onClose={() => setForm(null)}
          onSave={(rule) => {
            setRules((list) =>
              form.index === null ? [...list, rule] : list.map((x, i) => (i === form.index ? rule : x)),
            );
            setForm(null);
          }}
        />
      )}
      {removeIndex !== null && (
        <ConfirmDialog
          open
          title={rt.filterRemoveTitle}
          body={rt.filterRemoveBody}
          confirmLabel={rt.filterRemove}
          onConfirm={() => {
            setRules((list) => list.filter((_, i) => i !== removeIndex));
            setRemoving(null);
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </>
  );
}

function FilterForm({
  accountId,
  initial,
  onSave,
  onClose,
}: {
  accountId: string;
  initial?: SieveRuleT;
  onSave: (rule: SieveRuleT) => void;
  onClose: () => void;
}) {
  const [field, setField] = useState<SieveRuleT['field']>(initial?.field ?? 'from');
  const [contains, setContains] = useState(initial?.contains ?? '');
  const [action, setAction] = useState<SieveRuleT['action']>(initial?.action ?? 'move');
  const [folder, setFolder] = useState(initial?.folder ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [error, setError] = useState<string | null>(null);
  const folders = useFolders(accountId, true);
  const folderOptions = [
    { value: '', label: rt.pickFolder },
    ...[...(folders.data ?? [])]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((x) => ({ value: x.path, label: x.path })),
  ];
  if (folder && !folderOptions.some((o) => o.value === folder))
    folderOptions.push({ value: folder, label: folder });

  const submit = () => {
    if (!contains.trim()) return setError(rt.filterEmpty);
    if (action === 'move' && !folder) return setError(rt.filterNeedFolder);
    if (action === 'redirect' && !address.trim()) return setError(rt.filterNeedAddress);
    onSave({
      field,
      contains: contains.trim(),
      action,
      ...(action === 'move' ? { folder } : {}),
      ...(action === 'redirect' ? { address: address.trim() } : {}),
    });
  };

  return (
    <FormDialog
      open
      title={initial ? rt.filterTitleEdit : rt.filterTitleNew}
      submitLabel={initial ? k.save : k.add}
      error={error}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className={s.dialogBody}>
        <div className={s.plain}>
          <span className={kit.fieldLabel}>{rt.filterField}</span>
          <Select
            aria-label={rt.filterField}
            value={field}
            options={(['from', 'subject', 'recipient'] as const).map((x) => ({
              value: x,
              label: rt.filterFields[x],
            }))}
            onChange={setField}
          />
        </div>
        <Field
          label={rt.filterContains}
          value={contains}
          onChange={(v) => {
            setError(null);
            setContains(v);
          }}
          autoFocus
        />
        <div className={s.plain}>
          <span className={kit.fieldLabel}>{rt.filterAction}</span>
          <Select
            aria-label={rt.filterAction}
            value={action}
            options={(['move', 'markRead', 'delete', 'redirect'] as const).map((x) => ({
              value: x,
              label: rt.filterActions[x],
            }))}
            onChange={(v) => {
              setError(null);
              setAction(v);
            }}
          />
        </div>
        {action === 'move' && (
          <div className={s.plain}>
            <span className={kit.fieldLabel}>{rt.filterFolder}</span>
            <Select
              aria-label={rt.filterFolder}
              value={folder}
              options={folderOptions}
              onChange={setFolder}
            />
          </div>
        )}
        {action === 'redirect' && (
          <Field label={rt.filterAddress} type="email" value={address} onChange={setAddress} />
        )}
      </div>
    </FormDialog>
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
