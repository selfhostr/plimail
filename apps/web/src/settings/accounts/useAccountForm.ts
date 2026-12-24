// The add and edit logic of a mail account, shared by Réglages > Comptes (a dialog) and the first-run page:
// detect (autodiscover), test (`accounts.test`, nothing saved), then create or update. The two screens only
// draw it.
import { ApiError, type CallResult, type RouteById, route } from '@plimail/client';
import type { ConnectionProbe } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { nextFreeColor } from '../../accounts/palette.ts';
import { api } from '../../app/api.ts';
import { plainError } from '../../app/plain/plain.ts';
import { pushedStale } from '../../app/push.ts';
import { helpProviderOf } from '../../onboarding/providerHelp.ts';
import { codeOf, encryptionText, statusOf } from './errors.ts';
import { type JmapAddress, jmapAddressNeeded } from './jmapAddress.ts';
import { navigation, type OAuthProvider, oauthStartHref } from './oauthParams.ts';
import type { Provider } from './ProviderChoice.tsx';
import { type MailAccount, useAccountsScope } from './scope.ts';
import { a } from './strings.ts';

export type SavedAccount = MailAccount;
export type Discovered = CallResult<RouteById<'accounts.autodiscover'>>;
export type Security = 'SSL' | 'STARTTLS';
export type Protocol = 'imap' | 'jmap';

export type Draft = {
  protocol: Protocol;
  /** JMAP: the session URL or host, empty for discovery from the address's domain. */
  jmapUrl: string;
  /** JMAP: sign in with an API token instead of a username and password. */
  useToken: boolean;
  jmapToken: string;
  email: string;
  name: string;
  senderName: string;
  password: string;
  /** The account's own SMTP password, asked for only when it has one (an administrator's form). */
  smtpPassword: string;
  imapHost: string;
  imapPort: string;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: Security;
  user: string;
  smtpUser: string;
  skipVerify: boolean;
  color: string;
  unified: boolean;
};

export function draftOf(acc: MailAccount | null, taken: readonly string[]): Draft {
  return {
    protocol: acc?.protocol === 'jmap' ? 'jmap' : 'imap',
    jmapUrl: '',
    useToken: false,
    jmapToken: '',
    email: acc?.email_address ?? '',
    name: acc?.name ?? '',
    senderName: acc?.sender_name ?? '',
    password: '',
    smtpPassword: '',
    imapHost: acc?.imap_host ?? '',
    imapPort: String(acc?.imap_port ?? 993),
    imapSecurity: acc?.imap_tls === false ? 'STARTTLS' : 'SSL',
    smtpHost: acc?.smtp_host ?? '',
    smtpPort: String(acc?.smtp_port ?? 465),
    smtpSecurity: acc?.smtp_tls === 'STARTTLS' ? 'STARTTLS' : 'SSL',
    user: acc?.auth_user ?? '',
    smtpUser: acc?.smtp_auth_user ?? '',
    skipVerify: acc?.imap_skip_tls_verify ?? false,
    color: acc?.color ?? nextFreeColor(taken),
    unified: acc?.include_in_unified_inbox ?? true,
  };
}

export const validPort = (v: string) => /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535;
const sameHost = (x: string, y: string | null) =>
  x.trim().toLowerCase().replace(/\.+$/, '') === (y ?? '').toLowerCase();

export type Probe = z.infer<typeof ConnectionProbe>;
export type Test =
  | { state: 'running' }
  | { state: 'done'; imap: Probe; smtp: Probe | null }
  | { state: 'jmap'; probe: Probe; sessionUrl: string | null }
  | { state: 'invalid'; message: string }
  | { state: 'tooMany' }
  | { state: 'unreachable' };

export const passed = (t: Test | null) =>
  t?.state === 'jmap' ? t.probe.ok : t?.state === 'done' && t.imap.ok && (t.smtp === null || t.smtp.ok);

/** Which of the two providers this server sends to their own page, with an app of its own. */
export const signInsQuery = () => ({
  queryKey: ['integrations.status'] as const,
  queryFn: () => api.call(route('integrations.status'), {}),
  staleTime: 60_000,
});

/**
 * Adding, one step at a time: who hosts the mailbox; then Google's password form, a code to type at Microsoft, or the
 * address of any other, whose servers are looked up before the password. `blocked`: a Microsoft account this server
 * has no app for, and Microsoft takes no password.
 */
export type AddStep = 'provider' | 'google' | 'code' | 'blocked' | 'address' | 'details';

/** The servers of Gmail and of a company's domain at Google. */
const GOOGLE = {
  protocol: 'imap',
  user: '',
  imapHost: 'imap.gmail.com',
  imapPort: '993',
  imapSecurity: 'SSL',
  smtpHost: 'smtp.gmail.com',
  smtpPort: '587',
  smtpSecurity: 'STARTTLS',
  smtpUser: '',
  skipVerify: false,
} as const;

/** An address of another provider, typed under « Google » by mistake. */
const elsewhere = (email: string) =>
  /@(outlook|hotmail|live|msn)\./i.test(email) || !['google', null].includes(helpProviderOf(email));

/** Google shows an app password in four groups of four letters: the spaces are only there to read it. */
export const typedPassword = (password: string, imapHost: string) =>
  imapHost.trim().toLowerCase() === 'imap.gmail.com' && /^\s*(?:[a-z]{4}\s+){3}[a-z]{4}\s*$/i.test(password)
    ? password.replace(/\s+/g, '')
    : password;

export type AccountForm = ReturnType<typeof useAccountForm>;

export function useAccountForm(
  account: MailAccount | null,
  onSaved: (account: SavedAccount) => void,
  /** Réglages lets the person add an account whose test failed; the first-run page does not. */
  {
    addAnyway = true,
    from = 'settings',
  }: {
    addAnyway?: boolean;
    /** Where the provider sends the browser back to once the account is linked. */
    from?: 'settings' | 'app';
  } = {},
) {
  const qc = useQueryClient();
  const adding = account === null;
  const oauth = account?.oauth_provider ?? null;
  const scope = useAccountsScope();
  const listed = useQuery({
    queryKey: scope.mail.key,
    queryFn: ({ signal }) => scope.mail.list(signal),
    ...(scope.own && { staleTime: pushedStale }),
  });
  const taken = listed.data?.map((x) => x.color) ?? [];
  const [draft, setDraft] = useState(() => draftOf(account, taken));
  const [test, setTest] = useState<Test | null>(null);
  // A result is about the form as it was tested: any change to the form makes it stale.
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setTest((t) => (t?.state === 'running' ? t : null));
  };
  const [showServer, setShowServer] = useState(!adding);
  const [discovered, setDiscovered] = useState<Discovered | null>(null);
  const [step, setStep] = useState<AddStep>(adding ? 'provider' : 'details');
  /** What « Retour » leads to from Google's and Microsoft's steps: an address typed under « Autre » leads there too. */
  const [cameFrom, setCameFrom] = useState<'provider' | 'address'>('provider');
  /** The provider whose page the browser is leaving for. */
  const [redirecting, setRedirecting] = useState<OAuthProvider | null>(null);
  // Back from the provider's page (the browser restores this one): the form is usable again.
  useEffect(() => {
    const back = (e: PageTransitionEvent) => {
      if (e.persisted) setRedirecting(null);
    };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNeeds, setSavedNeeds] = useState<JmapAddress | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [smtpPasswordError, setSmtpPasswordError] = useState<string | null>(null);
  /** A password to type again: said on its field. True when the refusal was that. */
  const passwordMissing = (err: unknown): boolean => {
    const code = codeOf(err);
    if (code === 'smtp_password_required') setSmtpPasswordError(a.form.passwordAgain);
    else if (code === 'password_required') setPasswordError(a.form.passwordAgain);
    else if (code === 'password_required_for_host') {
      // The server says which one; an older one only knew of the host.
      const which = (err as ApiError).body as { password?: unknown };
      if (which.password === 'smtp') setSmtpPasswordError(a.form.passwordAgain);
      else setPasswordError(a.form.passwordAgain);
    } else return false;
    return true;
  };
  const current = account;
  // What the form shows for a port or an encryption the account does not say (or says « none ») is not a choice of the
  // user: it is sent once they change it.
  const [first] = useState(draft);
  const smtpServer = {
    ...((adding || draft.smtpPort !== first.smtpPort) && { smtp_port: Number(draft.smtpPort) }),
    ...((adding || draft.smtpSecurity !== first.smtpSecurity) && { smtp_tls: draft.smtpSecurity }),
  };
  const jmap = draft.protocol === 'jmap';
  const password = typedPassword(draft.password, draft.imapHost);
  // An account without a name is called by its address.
  const name = draft.name.trim() || (adding ? draft.email.trim() : '');
  const refresh = () => {
    // The mail accounts a calendar can be added from.
    void qc.invalidateQueries({ queryKey: scope.dav.mailKey });
    return qc.invalidateQueries({ queryKey: scope.mail.key });
  };

  const detect = useMutation({
    mutationFn: (email: string) => scope.mail.autodiscover(email),
    onSuccess: (r, email) => {
      setDiscovered(r);
      setDetectError(null);
      if (r.oauth && r.signIn === 'redirect') {
        setRedirecting(r.oauth);
        navigation.go(oauthStartHref(r.oauth, { from, email }));
        return;
      }
      setCameFrom('address');
      if (r.signIn === 'code' || r.signIn === 'unavailable') {
        setStep(r.signIn === 'code' ? 'code' : 'blocked');
        return;
      }
      if (r.provider === 'google') return toGoogle();
      setStep('details');
      setDraft((d) => ({
        ...d,
        name: d.name || r.domain,
        user: r.username,
        imapHost: r.imap.host,
        imapPort: String(r.imap.port),
        imapSecurity: r.imap.tls,
        smtpHost: r.smtp?.host ?? '',
        smtpPort: String(r.smtp?.port ?? 465),
        smtpSecurity: r.smtp?.tls ?? 'SSL',
        smtpUser: r.smtpUsername ?? '',
      }));
    },
    onError: (err) => {
      setDiscovered(null);
      const status = statusOf(err);
      // A bad address is corrected where it was typed; anything else leaves the servers to type.
      if (status !== 400 && (status !== 429 || from === 'settings')) {
        setShowServer(true);
        setStep('details');
      }
      setDetectError(
        status === 429 ? a.form.detectTooMany : status === 400 ? a.form.detectInvalid : a.form.detectFailed,
      );
    },
  });

  /** The JMAP fields of `accounts.create` and `accounts.test`: no IMAP or SMTP field travels. */
  function jmapBody(forTest: boolean) {
    const url = draft.jmapUrl.trim();
    const user = draft.user.trim();
    return {
      ...(forTest && current && { accountId: current.id }),
      protocol: 'jmap' as const,
      email_address: draft.email.trim(),
      ...(url && { jmap_session_url: url }),
      ...(draft.useToken
        ? { jmap_token: draft.jmapToken }
        : { auth_user: user || draft.email.trim(), ...(draft.password && { auth_pass: draft.password }) }),
    };
  }

  /** Tries the servers with the form's values, saving nothing. Resolves to the result (also kept for display). */
  async function runTest(): Promise<Test> {
    setTest({ state: 'running' });
    const smtpHost = draft.smtpHost.trim();
    let result: Test;
    try {
      if (jmap) {
        const r = await scope.mail.test(jmapBody(true));
        if (!('protocol' in r)) throw new Error('unexpected result');
        const out: Test = { state: 'jmap', probe: r.jmap, sessionUrl: r.session_url };
        setTest(out);
        return out;
      }
      const r = await scope.mail.test({
        ...(current && { accountId: current.id }),
        email_address: draft.email.trim(),
        imap_host: draft.imapHost.trim(),
        imap_port: Number(draft.imapPort),
        imap_skip_tls_verify: draft.skipVerify,
        smtp_host: smtpHost || null,
        ...(smtpHost && smtpServer),
        auth_user: draft.user.trim() || draft.email.trim(),
        ...(password && { auth_pass: password }),
        smtp_auth_user: draft.smtpUser.trim() || null,
        ...(draft.smtpPassword && { smtp_auth_pass: draft.smtpPassword }),
      });
      if ('protocol' in r) throw new Error('unexpected result');
      result = { state: 'done', imap: r.imap, smtp: r.smtp };
    } catch (err) {
      const status = statusOf(err);
      if (passwordMissing(err)) {
        setTest(null);
        return { state: 'invalid', message: '' };
      }
      result =
        status === 429
          ? { state: 'tooMany' }
          : status === 400 && err instanceof ApiError
            ? {
                state: 'invalid',
                message: scope.why?.(err) ?? encryptionText(err.message) ?? plainError(err, a.form.saveError),
              }
            : { state: 'unreachable' };
    }
    setTest(result);
    return result;
  }

  const save = useMutation({
    mutationFn: async () => {
      const port = Number(draft.imapPort);
      const smtpPort = Number(draft.smtpPort);
      const smtpUser = draft.smtpUser.trim() || null;
      if (current === null && jmap) {
        return scope.mail.create({
          ...jmapBody(false),
          name,
          sender_name: draft.senderName.trim() || null,
          color: draft.color,
        });
      }
      if (current === null) {
        return scope.mail.create({
          name,
          email_address: draft.email.trim(),
          sender_name: draft.senderName.trim() || null,
          color: draft.color,
          imap_host: draft.imapHost.trim(),
          imap_port: port,
          imap_skip_tls_verify: draft.skipVerify,
          ...(draft.smtpHost.trim() && {
            smtp_host: draft.smtpHost.trim(),
            smtp_port: smtpPort,
            smtp_tls: draft.smtpSecurity,
          }),
          auth_user: draft.user.trim() || draft.email.trim(),
          auth_pass: password,
          smtp_auth_user: smtpUser,
        });
      }
      return scope.mail.update(current.id, {
        name,
        sender_name: draft.senderName.trim() || null,
        color: draft.color,
        ...(scope.own && { include_in_unified_inbox: draft.unified }),
        auth_user: draft.user.trim() || null,
        ...(!oauth && jmap && draft.password ? { auth_pass: draft.password } : {}),
        ...(!oauth &&
          !jmap && {
            imap_host: draft.imapHost.trim(),
            imap_port: port,
            imap_skip_tls_verify: draft.skipVerify,
            smtp_host: draft.smtpHost.trim() || null,
            ...smtpServer,
            smtp_auth_user: smtpUser,
            ...(password && { auth_pass: password }),
            ...(draft.smtpPassword && { smtp_auth_pass: draft.smtpPassword }),
          }),
      });
    },
    onSuccess: (acc) => {
      setError(null);
      setPasswordError(null);
      void refresh();
      onSaved(acc);
    },
    onError: (err) => {
      const why = scope.why?.(err) ?? (err instanceof ApiError ? encryptionText(err.message) : null);
      if (passwordMissing(err)) return;
      const needs = jmap && err instanceof ApiError ? jmapAddressNeeded(err.message) : null;
      setSavedNeeds(needs);
      if (why) setError(why);
      else if (needs) setError(a.test.jmapAddressNeeded);
      else if (jmap && err instanceof ApiError && err.message.startsWith('JMAP'))
        setError(plainError(err, a.form.saveError));
      else setError(a.form.saveError);
    },
  });

  const portsOk = validPort(draft.imapPort) && (draft.smtpHost.trim() === '' || validPort(draft.smtpPort));
  const base =
    name !== '' &&
    (adding
      ? draft.email.trim() !== '' &&
        (jmap
          ? draft.useToken
            ? draft.jmapToken !== ''
            : draft.password !== ''
          : draft.imapHost.trim() !== '' && draft.password !== '')
      : true) &&
    (oauth !== null || jmap || portsOk);
  const testRunning = test?.state === 'running';
  /** Adding after a failed test: the second press adds the account anyway. */
  // The server found by the address alone is of another domain: its address is to be typed, and the field says why.
  const jmapAddress =
    draft.jmapUrl.trim() !== '' || !jmap
      ? null
      : ((test?.state === 'jmap' && !test.probe.ok ? jmapAddressNeeded(test.probe.error) : null) ??
        savedNeeds);
  const failedTest =
    addAnyway &&
    adding &&
    test !== null &&
    !testRunning &&
    !passed(test) &&
    // Google refused the password: another one is to be typed, an account that cannot open helps nobody.
    !(step === 'google' && test.state === 'done' && !test.imap.ok && test.imap.code === 'auth_failed');

  async function submit() {
    if (adding && !failedTest && !passed(test)) {
      if (!(await runTest().then(passed))) return;
    }
    if (
      !adding &&
      !oauth &&
      !jmap &&
      current &&
      !sameHost(draft.imapHost, current.imap_host) &&
      draft.password === ''
    ) {
      setPasswordError(scope.own ? a.form.passwordRequired : a.form.passwordAgain);
      return;
    }
    setPasswordError(null);
    setSmtpPasswordError(null);
    setError(null);
    save.mutate();
  }

  const toGoogle = () => {
    setDraft((d) => ({ ...d, ...GOOGLE }));
    setStep('google');
  };

  /** The first screen: who hosts the mailbox. */
  async function choose(provider: Provider) {
    setCameFrom('provider');
    if (provider === 'other') return setStep('address');
    // Signing in at Google or Microsoft is the person's own: an administrator who helps them has the password form.
    if (provider === 'microsoft') return setStep(scope.own ? 'code' : 'blocked');
    const offered = scope.own && (await qc.fetchQuery(signInsQuery()).catch(() => null))?.google.signIn;
    if (!offered) return toGoogle();
    setRedirecting('google');
    navigation.go(oauthStartHref('google', { from }));
  }

  /** One step back, with nothing left of the one it leaves but the address. */
  const back = () => {
    setTest(null);
    setError(null);
    setDetectError(null);
    setPasswordError(null);
    setDiscovered(null);
    setShowServer(false);
    setDraft((d) => ({ ...draftOf(null, []), color: d.color, email: d.email }));
    setStep(step === 'address' ? 'provider' : step === 'details' ? 'address' : cameFrom);
  };

  /** The servers typed by hand: nothing was found, or the mailbox is not at Microsoft after all. */
  const typeServers = () => {
    setDiscovered(null);
    setDetectError(null);
    setShowServer(true);
    setStep('details');
  };

  /** Google's form: an address of another provider goes where it belongs, and its password nowhere. */
  const submitGoogle = () => {
    const email = draft.email.trim();
    if (!elsewhere(email)) return void submit();
    set('password', '');
    detect.mutate(email);
  };

  return {
    adding,
    jmap,
    oauth,
    step,
    redirecting,
    choose,
    /** Known for Microsoft's steps only when it was typed under « Autre »: there, it is the one to sign in with. */
    microsoftEmail: cameFrom === 'address' ? draft.email.trim() : '',
    back,
    typeServers,
    submitGoogle,
    /** This release has no app for the code: the address says what can be done, as before. */
    codeUnavailable: () => setStep('address'),
    current,
    draft,
    set,
    test,
    showServer,
    setShowServer,
    discovered,
    detect,
    detectError,
    error,
    passwordError,
    setPasswordError,
    smtpPasswordError,
    setSmtpPasswordError,
    save,
    base,
    testRunning,
    failedTest,
    jmapAddress,
    submit,
    runTest,
  };
}
