import { useAiSettings } from '../screens/ai/queries.ts';
import { ErrorText, Grid, Group, Loading, Note, Row, Status } from '../settings/kit/Kit.tsx';
import s from './Admin.module.css';
import { ad } from './strings.ts';

const t = ad.ai;

/**
 * The instance's AI configuration, read only: the operator sets it in the environment (`AI_PROVIDERS`,
 * `AI_*_MODEL`), so the page shows what the server offers and names the variable that changes each value.
 * It reads `ai.getSettings`, which lists the providers offered to the signed-in admin.
 */
export function AiSection() {
  const query = useAiSettings();
  return (
    <Grid>
      <Group title={t.title} info={t.info} hint={t.readOnly} wide>
        {query.isPending ? (
          <Loading />
        ) : query.isError ? (
          <ErrorText>{t.loadError}</ErrorText>
        ) : query.data.providers.length === 0 ? (
          <div className={s.form}>
            <Status tone="muted">{t.off}</Status>
            <Note>{t.offHint}</Note>
          </div>
        ) : (
          <Providers providers={query.data.providers} />
        )}
      </Group>
    </Grid>
  );
}

function Providers({
  providers,
}: {
  providers: {
    id: string;
    label: string;
    local: boolean;
    needsKey: boolean;
    needsBaseUrl: boolean;
    defaultModel: string | null;
  }[];
}) {
  return (
    <>
      <Row label={t.providersVar} hint={t.variable}>
        <code>{providers.map((p) => p.id).join(', ')}</code>
      </Row>
      {providers.map((p) => (
        <section key={p.id} aria-label={p.label}>
          <h3 className={s.sub}>{p.label}</h3>
          <Row label={p.local ? t.local : t.remote} />
          <Row label={t.key} hint={p.needsKey ? t.keyUser : t.keyNone} />
          <Row label={t.address} hint={p.needsBaseUrl ? t.addressUser : t.addressOperator} />
          <Row label={t.model} hint={t.changeModel(t.modelVar(p.id))}>
            <code>{p.defaultModel ?? t.modelNone}</code>
          </Row>
        </section>
      ))}
    </>
  );
}
