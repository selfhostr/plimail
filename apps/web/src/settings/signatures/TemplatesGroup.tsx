// Réglages > Signatures: the reply templates, next to the signatures they resemble.
import { useState } from 'react';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Row,
  RowMenu,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { plainPreview } from './preview.ts';
import { SignatureEditor } from './SignatureEditor.tsx';
import s from './Signatures.module.css';
import { sg } from './strings.ts';
import { TEMPLATES_MAX, type Template, upsert, useTemplates } from './templates.ts';

type Dialog = { kind: 'form'; template: Template | null } | { kind: 'delete'; template: Template } | null;

export function TemplatesGroup() {
  const { query, patch, list, write } = useTemplates();
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  return (
    <Group
      title={sg.templates}
      info={sg.templatesInfo}
      action={
        list.length < TEMPLATES_MAX ? (
          <TextButton onPress={() => setDialog({ kind: 'form', template: null })}>
            {sg.newTemplate}
          </TextButton>
        ) : undefined
      }
    >
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : list.length === 0 ? (
        <Empty>{sg.templatesEmpty}</Empty>
      ) : (
        <List label={sg.templates}>
          {list.map((tpl) => (
            <li key={tpl.id}>
              <Row label={tpl.name} hint={plainPreview(tpl.html)}>
                <RowMenu
                  label={sg.menu(tpl.name)}
                  actions={[
                    {
                      id: 'edit',
                      label: sg.edit,
                      onAction: () => setDialog({ kind: 'form', template: tpl }),
                    },
                    {
                      id: 'remove',
                      label: sg.remove,
                      danger: true,
                      onAction: () => setDialog({ kind: 'delete', template: tpl }),
                    },
                  ]}
                />
              </Row>
            </li>
          ))}
        </List>
      )}
      {patch.isError && dialog === null ? <ErrorText>{k.saveError}</ErrorText> : null}
      {dialog?.kind === 'form' && (
        <TemplateForm
          key={dialog.template?.id ?? 'new'}
          template={dialog.template}
          pending={patch.isPending}
          failed={patch.isError}
          onSave={(t) => write(upsert(list, t), close)}
          onClose={close}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          open
          title={sg.deleteTemplateTitle(dialog.template.name)}
          body={sg.deleteTemplateBody}
          confirmLabel={sg.deleteConfirm}
          pending={patch.isPending}
          error={patch.isError ? k.saveError : null}
          onConfirm={() =>
            write(
              list.filter((x) => x.id !== dialog.template.id),
              close,
            )
          }
          onCancel={close}
        />
      )}
    </Group>
  );
}

function TemplateForm({
  template,
  pending,
  failed,
  onSave,
  onClose,
}: {
  template: Template | null;
  pending: boolean;
  failed: boolean;
  onSave: (t: Template) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [html, setHtml] = useState(template?.html ?? '');
  return (
    <FormDialog
      open
      title={template ? sg.editTemplate : sg.newTemplate}
      submitLabel={template ? k.save : sg.create}
      pending={pending}
      canSubmit={name.trim() !== ''}
      error={failed ? k.saveError : null}
      onSubmit={() => onSave({ id: template?.id ?? crypto.randomUUID(), name: name.trim(), html })}
      onClose={onClose}
    >
      <Field label={sg.name} value={name} onChange={setName} placeholder={sg.templatePlaceholder} autoFocus />
      <div className={s.editor}>
        <span className={s.editorLabel}>{sg.templateContent}</span>
        <SignatureEditor html={html} onChange={setHtml} />
      </div>
    </FormDialog>
  );
}
