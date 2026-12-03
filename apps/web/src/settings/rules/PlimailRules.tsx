import { ApiError, route } from '@plimail/client';
import { IconChevronDown, IconChevronUp, IconClose } from '@plimail/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type Account, api, useAccounts, useFolders } from '../../app/api.ts';
import { takeRuleSeed } from '../../screens/mail/actions/ruleSeed.ts';
import { Select, Toggle } from '../Controls.tsx';
import f from '../Fields.module.css';
import {
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  IconButton,
  kit,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { ForwardReauthDialog, needsReauth } from './ForwardReauth.tsx';
import s from './Rules.module.css';
import {
  type Act,
  type ActionType,
  CATEGORIES,
  type Cond,
  type Field as CondField,
  type Draft,
  emptyDraft,
  FIELDS,
  OPERATORS,
  parseRow,
  problem,
  type Row as RuleRow,
  rowBody,
  summary,
  toBody,
  typesFor,
} from './ruleModel.ts';
import { rt, ruleServerErrors } from './strings.ts';

function useRules() {
  return useQuery({
    queryKey: ['rules.list'],
    queryFn: ({ signal }) => api.call(route('rules.list'), {}, { signal }),
  });
}

function ruleError(err: unknown): string {
  if (err instanceof ApiError && err.status !== 500) return ruleServerErrors[err.message] ?? k.saveError;
  return k.saveError;
}

type Dialog =
  | { kind: 'new'; draft?: Draft }
  | { kind: 'edit'; row: RuleRow; draft: Draft }
  | { kind: 'delete'; row: RuleRow }
  | null;

export function PlimailRules() {
  const qc = useQueryClient();
  const rules = useRules();
  const accounts = useAccounts();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['rules.list'] });

  // « Créer une règle à partir de ce mail » lands here with the conditions it chose: the form opens with them.
  // Taken in an effect, once, so that a second render does not lose it.
  useEffect(() => {
    const seed = takeRuleSeed();
    if (seed) {
      setDialog({
        kind: 'new',
        draft: { ...emptyDraft(), accountId: seed.accountId, conditions: seed.conditions },
      });
    }
  }, []);

  const toggle = useMutation({
    mutationFn: (v: { row: RuleRow; enabled: boolean }) =>
      api.call(route('rules.update'), { params: { id: v.row.id }, body: rowBody(v.row, v.enabled) }),
    onMutate: () => setError(null),
    onError: () => setError(rt.toggleError),
    onSettled: refresh,
  });

  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.call(route('rules.reorder'), { body: { ids } }),
    onMutate: async (ids) => {
      setError(null);
      await qc.cancelQueries({ queryKey: ['rules.list'] });
      const before = qc.getQueryData<RuleRow[]>(['rules.list']);
      if (before) {
        qc.setQueryData(
          ['rules.list'],
          ids.map((id) => before.find((r) => r.id === id)).filter((r): r is RuleRow => !!r),
        );
      }
      return { before };
    },
    onError: (_e, _v, ctx) => {
      setError(rt.moveError);
      if (ctx?.before) qc.setQueryData(['rules.list'], ctx.before);
    },
    onSettled: refresh,
  });

  const runNow = useMutation({
    mutationFn: () => api.call(route('rules.run'), { body: {} }),
    onMutate: () => setRun(null),
    onSuccess: () => setRun({ tone: 'info', text: rt.runStarted }),
    onError: (err) => {
      const text =
        err instanceof ApiError && err.code === 'rules_unavailable'
          ? rt.runUnavailable
          : err instanceof ApiError && err.status === 409
            ? rt.runBusy
            : rt.runError;
      setRun({ tone: 'error', text });
    },
  });

  const move = (index: number, by: -1 | 1) => {
    const ids = (rules.data ?? []).map((r) => r.id);
    const target = index + by;
    const a = ids[index];
    const b = ids[target];
    if (a === undefined || b === undefined) return;
    ids[index] = b;
    ids[target] = a;
    reorder.mutate(ids);
  };

  const accountName = (id: string | null) =>
    id === null ? rt.allAccounts : (accounts.data?.find((a) => a.id === id)?.name ?? rt.allAccounts);
  const list = rules.data ?? [];

  return (
    <Group
      wide
      title={rt.rules}
      hint={rt.rulesHint}
      action={
        <span className={s.line}>
          <TextButton onPress={() => runNow.mutate()} isDisabled={runNow.isPending}>
            {runNow.isPending ? rt.running : rt.runNow}
          </TextButton>
          <TextButton onPress={() => setDialog({ kind: 'new' })}>{rt.newRule}</TextButton>
        </span>
      }
    >
      {run && (run.tone === 'error' ? <ErrorText>{run.text}</ErrorText> : <Note>{run.text}</Note>)}
      {rules.isPending ? (
        <Loading />
      ) : rules.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : list.length === 0 ? (
        <Empty>{rt.noRules}</Empty>
      ) : (
        <List label={rt.rulesList}>
          {list.map((row, i) => {
            const draft = parseRow(row);
            const name = row.name.trim() || rt.unnamed;
            const hint = draft
              ? `${summary(draft)}${row.stop_processing ? ` · ${rt.stops}` : ''}`
              : rt.custom;
            return (
              <li key={row.id}>
                <Row label={name} hint={hint}>
                  <Status tone="muted">{accountName(row.account_id)}</Status>
                  <Toggle
                    aria-label={rt.enable(name)}
                    checked={row.enabled}
                    onChange={(enabled) => toggle.mutate({ row, enabled })}
                  />
                  <IconButton
                    aria-label={rt.up(name)}
                    isDisabled={i === 0 || reorder.isPending}
                    onPress={() => move(i, -1)}
                    icon={<IconChevronUp size="sm" />}
                  />
                  <IconButton
                    aria-label={rt.down(name)}
                    isDisabled={i === list.length - 1 || reorder.isPending}
                    onPress={() => move(i, 1)}
                    icon={<IconChevronDown size="sm" />}
                  />
                  <RowMenu
                    label={rt.menu(name)}
                    actions={[
                      {
                        id: 'edit',
                        label: k.edit,
                        disabled: !draft,
                        ...(draft ? {} : { hint: rt.custom }),
                        onAction: () => draft && setDialog({ kind: 'edit', row, draft }),
                      },
                      {
                        id: 'delete',
                        label: k.remove,
                        danger: true,
                        onAction: () => setDialog({ kind: 'delete', row }),
                      },
                    ]}
                  />
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {dialog?.kind === 'new' && (
        <RuleForm initial={dialog.draft} onClose={() => setDialog(null)} accounts={accounts.data ?? []} />
      )}
      {dialog?.kind === 'edit' && (
        <RuleForm
          row={dialog.row}
          initial={dialog.draft}
          onClose={() => setDialog(null)}
          accounts={accounts.data ?? []}
        />
      )}
      {dialog?.kind === 'delete' && <DeleteRule row={dialog.row} onClose={() => setDialog(null)} />}
    </Group>
  );
}

function DeleteRule({ row, onClose }: { row: RuleRow; onClose: () => void }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api.call(route('rules.delete'), { params: { id: row.id } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['rules.list'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={rt.deleteTitle(row.name.trim() || rt.unnamed)}
      body={rt.deleteBody}
      confirmLabel={k.remove}
      pending={del.isPending}
      error={del.isError ? k.saveError : null}
      onConfirm={() => del.mutate()}
      onCancel={onClose}
    />
  );
}

function RuleForm({
  row,
  initial,
  accounts,
  onClose,
}: {
  row?: RuleRow;
  initial?: Draft;
  accounts: readonly Account[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(initial ?? emptyDraft());
  const [shown, setShown] = useState<string | null>(null);
  const folders = useFolders(d.accountId, d.accountId !== '');
  // a new forward target: the server asks for the password (403 reauth_required), the save goes again with it
  const [reauth, setReauth] = useState<{ wrong: boolean } | null>(null);
  const save = useMutation({
    mutationFn: (currentPassword?: string) => {
      const body = { ...toBody(d), ...(currentPassword ? { currentPassword } : {}) };
      return row
        ? api.call(route('rules.update'), { params: { id: row.id }, body })
        : api.call(route('rules.create'), { body });
    },
    onMutate: () => setReauth(null),
    onError: (err) => {
      const auth = needsReauth(err);
      if (auth) setReauth({ wrong: auth === 'wrong_password' });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['rules.list'] });
      onClose();
    },
  });
  const patch = (p: Partial<Draft>) => {
    setShown(null);
    setD((x) => ({ ...x, ...p }));
  };
  const setCond = (i: number, p: Partial<Cond>) =>
    patch({ conditions: d.conditions.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const setAct = (i: number, p: Partial<Act>) =>
    patch({ actions: d.actions.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  const folderOptions = [
    { value: '', label: rt.pickFolder },
    ...[...(folders.data ?? [])]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((x) => ({ value: x.path, label: x.path })),
  ];

  const submit = () => {
    const p = problem(d);
    if (p) setShown(p);
    else save.mutate(undefined);
  };

  return (
    <>
      <FormDialog
        open
        title={row ? rt.editTitle : rt.createTitle}
        submitLabel={row ? k.save : rt.create}
        pending={save.isPending}
        error={shown ?? (save.isError && !needsReauth(save.error) ? ruleError(save.error) : null)}
        onSubmit={submit}
        onClose={onClose}
      >
        <div className={`${f.page} ${s.dialogBody}`}>
          <Field
            label={rt.name}
            value={d.name}
            onChange={(name) => patch({ name })}
            placeholder={rt.namePlaceholder}
            autoFocus
          />
          <div className={s.plain}>
            <span className={kit.fieldLabel}>{rt.account}</span>
            <Select
              aria-label={rt.account}
              value={d.accountId}
              options={[
                { value: '', label: rt.allAccounts },
                ...accounts.map((a) => ({ value: a.id, label: a.name })),
              ]}
              onChange={(accountId) =>
                patch({
                  accountId,
                  actions: accountId ? d.actions : d.actions.filter((a) => a.type !== 'move'),
                })
              }
            />
          </div>

          <fieldset className={s.plain}>
            <legend className={s.sub}>{rt.conditions}</legend>
            <div className={s.line}>
              <Select
                aria-label={rt.logic}
                value={d.logic}
                options={[
                  { value: 'AND', label: rt.logicAll },
                  { value: 'OR', label: rt.logicAny },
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
                  options={FIELDS.map((x) => ({ value: x, label: rt.fields[x] }))}
                  onChange={(field: CondField) =>
                    setCond(i, {
                      field,
                      operator: 'contains',
                      value: field === 'read_status' ? 'unread' : '',
                      headerName: '',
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
                {c.field !== 'has_attachment' && c.field !== 'read_status' && (
                  <>
                    <Select
                      aria-label={rt.conditionOperator(i + 1)}
                      value={c.operator}
                      options={OPERATORS.map((x) => ({ value: x, label: rt.operators[x] }))}
                      onChange={(operator) => setCond(i, { operator })}
                    />
                    <input
                      className={`${kit.input} ${s.grow}`}
                      aria-label={rt.conditionValue(i + 1)}
                      placeholder={rt.valuePlaceholder}
                      value={c.value}
                      onChange={(e) => setCond(i, { value: e.target.value })}
                    />
                  </>
                )}
                {c.field === 'read_status' && (
                  <Select
                    aria-label={rt.conditionValue(i + 1)}
                    value={c.value === 'read' ? 'read' : 'unread'}
                    options={[
                      { value: 'unread', label: rt.readStates.unread },
                      { value: 'read', label: rt.readStates.read },
                    ]}
                    onChange={(value) => setCond(i, { value })}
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
                isDisabled={d.conditions.length >= 20}
                onPress={() =>
                  patch({
                    conditions: [
                      ...d.conditions,
                      { field: 'from', operator: 'contains', value: '', headerName: '' },
                    ],
                  })
                }
              >
                {rt.addCondition}
              </TextButton>
            </div>
          </fieldset>

          <fieldset className={s.plain}>
            <legend className={s.sub}>{rt.actions}</legend>
            {d.actions.map((a, i) => {
              const types = typesFor(d.actions, i, d.accountId === '');
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: actions have no id; rows are only added or removed
                <div key={i} className={s.line}>
                  <Select
                    aria-label={rt.actionType(i + 1)}
                    value={a.type}
                    options={types.map((x) => ({ value: x, label: rt.actionTypes[x] }))}
                    onChange={(type: ActionType) =>
                      setAct(i, { type, value: type === 'set_category' ? 'newsletter' : '' })
                    }
                  />
                  {a.type === 'move' && (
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
                  {a.type === 'forward' && (
                    <input
                      className={`${kit.input} ${s.grow}`}
                      type="email"
                      aria-label={rt.actionValue(i + 1)}
                      placeholder={rt.forwardTo}
                      value={a.value}
                      onChange={(e) => setAct(i, { value: e.target.value })}
                    />
                  )}
                  {a.type === 'set_category' && (
                    <Select
                      aria-label={rt.actionValue(i + 1)}
                      value={a.value || 'newsletter'}
                      options={CATEGORIES.map((x) => ({ value: x, label: rt.categories[x] }))}
                      onChange={(value) => setAct(i, { value })}
                    />
                  )}
                  <IconButton
                    aria-label={rt.removeAction(i + 1)}
                    icon={<IconClose size="sm" />}
                    isDisabled={d.actions.length === 1}
                    onPress={() => patch({ actions: d.actions.filter((_, j) => j !== i) })}
                  />
                </div>
              );
            })}
            <div>
              <TextButton
                isDisabled={typesFor(d.actions, -1, d.accountId === '').length === 0}
                onPress={() => {
                  const free = typesFor(d.actions, -1, d.accountId === '')[0];
                  if (free)
                    patch({
                      actions: [
                        ...d.actions,
                        { type: free, value: free === 'set_category' ? 'newsletter' : '' },
                      ],
                    });
                }}
              >
                {rt.addAction}
              </TextButton>
            </div>
          </fieldset>

          <Check label={rt.stopProcessing} checked={d.stop} onChange={(stop) => patch({ stop })} />
        </div>
      </FormDialog>
      {reauth && (
        <ForwardReauthDialog
          wrong={reauth.wrong}
          pending={save.isPending}
          onSubmit={(password) => save.mutate(password)}
          onCancel={() => setReauth(null)}
        />
      )}
    </>
  );
}
