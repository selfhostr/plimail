import { useEffect } from 'react';
import {
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Note,
  Row,
  Status,
  TextButton,
  type Tone,
} from '../settings/kit/Kit.tsx';
import { ago, k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { adx } from './extra.ts';
import type { AdminStatus, ServiceState } from './proposedRoutes.ts';
import { isForbidden, isMissing, useAdminStatus, useHealth, useVersion } from './queries.ts';
import { ad, bytes, duration } from './strings.ts';

const tone: Record<ServiceState, Tone> = { ok: 'ok', degraded: 'warn', down: 'bad', disabled: 'muted' };

/** One mail account as the page shows it, from `admin.status` or, without it, from `system.health`. */
type AccountLine = {
  id: string;
  name: string;
  owner: string | null;
  mode: string | null;
  lastSyncAt: string | null;
  cause: string | null;
};

/** An account is failing when the health check names a problem, the last sync failed, or it is not connected. */
export function failing(a: {
  problem?: string | null;
  lastError: string | null;
  connected: boolean;
}): string | null {
  return a.problem || a.lastError || (a.connected ? null : adx.notConnected);
}

function Accounts({ lines, total }: { lines: AccountLine[]; total: number }) {
  const h = ad.health;
  const bad = lines.filter((l) => l.cause);
  return (
    <Group
      title={h.accountsTitle}
      action={
        bad.length > 0 && (
          <Status tone="bad" live>
            {h.accountsFailing(bad.length)}
          </Status>
        )
      }
      wide
    >
      {total === 0 ? (
        <Empty>{h.noAccounts}</Empty>
      ) : bad.length === 0 ? (
        <Row label={h.accountsOk(total)}>
          <Status tone="ok" text>
            {h.states.ok}
          </Status>
        </Row>
      ) : (
        <>
          <List label={h.accountsFailing(bad.length)}>
            {bad.map((l) => (
              <li key={l.id}>
                <Row
                  label={l.owner ? `${l.name} (${l.owner})` : l.name}
                  hint={
                    <>
                      <span className={s.cause}>{l.cause}</span>
                      {[l.mode && (h.mode[l.mode] ?? l.mode), h.lastSync(ago(l.lastSyncAt))]
                        .filter(Boolean)
                        .join(' · ')}
                    </>
                  }
                >
                  <Status tone="bad" text>
                    {h.states.down}
                  </Status>
                </Row>
              </li>
            ))}
          </List>
          {total > bad.length && (
            <Row label={h.accountsOk(total - bad.length)}>
              <Status tone="ok" text>
                {h.states.ok}
              </Status>
            </Row>
          )}
        </>
      )}
    </Group>
  );
}

function Full({
  st,
  onRefresh,
  refreshing,
}: {
  st: AdminStatus;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const h = ad.health;
  const diskLow = st.disk && st.disk.freeBytes / st.disk.totalBytes < 0.1;
  const started = Date.parse(st.startedAt);
  return (
    <Grid>
      <Group
        title={h.instanceTitle}
        action={
          <TextButton onPress={onRefresh} isDisabled={refreshing}>
            {refreshing ? k.pending : h.refresh}
          </TextButton>
        }
      >
        <Row label={h.overall}>
          <Status tone={st.status === 'ok' ? 'ok' : 'warn'} text>
            {st.status === 'ok' ? h.overallOk : h.overallDegraded}
          </Status>
        </Row>
        <Row label={h.version}>
          <span className={s.mono}>{`${st.version} (${st.sha})`}</span>
        </Row>
        {!Number.isNaN(started) && (
          <Row label={h.uptime}>
            <span className={s.value}>{duration(Math.max(0, (Date.now() - started) / 1000))}</span>
          </Row>
        )}
        <Row label={h.migrations} hint={h.migrationsValue(st.migrations.applied, st.migrations.latest)}>
          {st.migrations.pending > 0 ? (
            <Status tone="warn" text>
              {h.migrationsPending(st.migrations.pending)}
            </Status>
          ) : (
            <Status tone="ok" text>
              {h.states.ok}
            </Status>
          )}
        </Row>
        {st.disk && (
          <Row
            label={h.disk}
            hint={`${st.disk.path} · ${h.diskValue(bytes(st.disk.freeBytes), bytes(st.disk.totalBytes))}`}
          >
            <Status tone={diskLow ? 'warn' : 'ok'} text>
              {diskLow ? h.diskLow : h.states.ok}
            </Status>
          </Row>
        )}
      </Group>
      <Group title={h.servicesTitle}>
        <List label={h.servicesTitle}>
          {st.services.map((sv) => (
            <li key={sv.id}>
              <Row label={h.services[sv.id] ?? sv.id} hint={sv.detail ?? undefined}>
                <Status tone={tone[sv.state]} text>
                  {h.states[sv.state]}
                </Status>
              </Row>
            </li>
          ))}
        </List>
      </Group>
      <Accounts
        total={st.accounts.length}
        lines={st.accounts.map((a) => ({
          id: a.accountId,
          name: a.email,
          owner: a.username,
          mode: a.mode,
          lastSyncAt: a.lastSyncAt,
          cause: failing(a),
        }))}
      />
    </Grid>
  );
}

/** A server without `admin.status`: the version, the overall state and the failing accounts of `/api/health`. */
function Fallback() {
  const h = ad.health;
  const health = useHealth();
  const version = useVersion();
  const accounts = health.data?.accounts ?? [];
  return (
    <>
      <Note>{h.noDetail}</Note>
      <Grid>
        <Group title={h.instanceTitle}>
          <Row label={h.overall}>
            {health.data ? (
              <Status tone={health.data.status === 'ok' ? 'ok' : 'warn'} text>
                {health.data.status === 'ok' ? h.overallOk : h.overallDegraded}
              </Status>
            ) : health.isError ? (
              <Status tone="bad" text>
                {h.states.down}
              </Status>
            ) : (
              <span className={s.value}>{k.loading}</span>
            )}
          </Row>
          <Row label={h.version}>
            <span className={s.mono}>
              {version.data
                ? `${version.data.version} (${version.data.sha})`
                : version.isError
                  ? '—'
                  : k.loading}
            </span>
          </Row>
        </Group>
        {health.data && (
          <Accounts
            total={accounts.length}
            lines={accounts.map((a) => ({
              id: a.accountId,
              name: `${h.unknownAccount} ${a.accountId.slice(0, 8)}`,
              owner: null,
              mode: a.mode,
              lastSyncAt: a.lastSyncAt,
              cause: failing(a),
            }))}
          />
        )}
      </Grid>
    </>
  );
}

/** What the last day's requests say of https, when an operator has something to do about it. */
function HttpsNotice() {
  const https = useHealth().data?.https;
  if (!https?.proxySilent && !https?.plainHttp) return null;
  return (
    <Group title={adx.https.title} wide>
      {https.plainHttp && (
        <Row label={adx.https.plainHttp} hint={adx.https.plainHttpHint}>
          <Status tone="warn" text>
            {adx.https.toFix}
          </Status>
        </Row>
      )}
      {https.proxySilent && (
        <Row label={adx.https.proxySilent} hint={adx.https.proxySilentHint}>
          <Status tone="warn" text>
            {adx.https.toFix}
          </Status>
        </Row>
      )}
    </Group>
  );
}

export function HealthSection(props: { onForbidden: () => void }) {
  return (
    <>
      <HttpsNotice />
      <ServerState {...props} />
    </>
  );
}

function ServerState({ onForbidden }: { onForbidden: () => void }) {
  const h = ad.health;
  const status = useAdminStatus();
  useEffect(() => {
    if (isForbidden(status.error)) onForbidden();
  }, [status.error, onForbidden]);
  if (status.isPending) return <Loading />;
  if (status.data)
    return <Full st={status.data} onRefresh={() => void status.refetch()} refreshing={status.isFetching} />;
  if (isForbidden(status.error)) return null;
  if (isMissing(status.error)) return <Fallback />;
  return (
    <>
      <ErrorText>{h.loadError}</ErrorText>
      <Fallback />
    </>
  );
}
