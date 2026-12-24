// Every setting by name: what the search of the settings looks through. `index.test.tsx` opens each page and fails on a
// setting that is not here, so the list follows the pages. Loaded when the search is used, with the words of all pages.
import { adx } from '../../admin/extra.ts';
import type { AdminSectionId } from '../../admin/sections.ts';
import { ad } from '../../admin/strings.ts';
import { pgp } from '../../pgp/strings.ts';
import { p } from '../../pwa/strings.ts';
import { ta } from '../../screens/ai/strings.ts';
import { tb } from '../../screens/chat/moreStrings.ts';
import { lb } from '../../screens/mail/labels/strings.ts';
import { t } from '../../strings.ts';
import { a } from '../accounts/strings.ts';
import { a as adv } from '../advanced/strings.ts';
import { at } from '../autoreply/strings.ts';
import { c } from '../calendar/strings.ts';
import { t as ct } from '../contacts/strings.ts';
import { d } from '../data/strings.ts';
import { n } from '../notifications/strings.ts';
import { rt } from '../rules/strings.ts';
import { type PartId, type SectionId, sectionName } from '../sections.tsx';
import { sec } from '../security/strings.ts';
import { sg } from '../signatures/strings.ts';
import { y } from '../system/strings.ts';
import { sw } from './copy.ts';
import { score } from './match.ts';

type Topic = keyof typeof sw.words;
type Place = { section: SectionId; part?: PartId } | { admin: AdminSectionId };

export type Setting = {
  /** The label of its row, or the title of a group that is one setting (a list, an editor). */
  name: string;
  /** The title of its group; the same as `name` for a group. */
  group: string;
  topic?: Topic | undefined;
  place: Place;
  /** Folded under « Avancé » at the foot of its page. */
  advanced?: boolean;
};

/** `[title of the group, topic of the group, [name of a row, its topic when it has its own]...]`. */
type Lines = [group: string, topic: Topic | null, ...rows: (string | [name: string, topic: Topic])[]];

/** The groups that are a setting of their own are found by their title too. */
function page(place: Place, ...groups: Lines[]): Setting[] {
  return groups.flatMap(([group, topic, ...rows]) => [
    ...(topic || rows.length === 0 ? [{ name: group, group, topic: topic ?? undefined, place }] : []),
    ...rows.map((row): Setting => {
      const [name, own] = typeof row === 'string' ? [row, topic ?? undefined] : row;
      return { name, group, topic: own, place };
    }),
  ]);
}

/** Read at each use: the words are those of the language in force. */
export function allSettings(): Setting[] {
  const g = t.general;
  const st = ta.settings;
  const x = adx.setting;
  const list = [
    ...page({ section: 'general' }, [
      t.sections.general,
      null,
      [g.theme, 'theme'],
      [g.language, 'language'],
      [g.timeFormat, 'time'],
      [g.textSize, 'size'],
      [g.density, 'density'],
      [g.shortcuts, 'keys'],
    ]),
    ...page(
      { section: 'notifications' },
      [n.table.title, 'sources'],
      [n.browserTitle, null, [n.pushLabel, 'push'], [p.hideContentRow, 'hide']],
      [
        n.soundTitle,
        null,
        [n.soundsLabel, 'sound'],
        [n.soundLabel, 'sound'],
        [n.volumeLabel, 'sound'],
        [n.previewLabel, 'sound'],
        [p.badgeRow, 'badge'],
        [p.tabBadgeRow, 'tab'],
      ],
      [n.quietTitle, 'quiet'],
      [n.vipsTitle, 'vip'],
      [n.threadsTitle, 'muted'],
    ),
    ...page(
      { section: 'accounts', part: 'accounts' },
      [t.sections.accounts, null, [a.profile.label, 'profile']],
      [a.mail.title, 'accounts'],
      [a.dav.cal.title, 'caldav'],
      [a.dav.card.title, 'carddav'],
    ),
    ...page({ section: 'accounts', part: 'data' }, [
      t.parts.data,
      null,
      [d.dataTitle, 'data'],
      [d.deleteRow, 'leave'],
    ]),
    ...page(
      { section: 'mail', part: 'behaviour' },
      [
        t.groups.reading,
        null,
        [g.together, 'threads'],
        [g.allInboxes, 'inboxes'],
        [g.accountColors, 'colors'],
        [g.sidebarColors, 'colors'],
        [g.senderAddress, 'sender'],
        [g.images, 'images'],
        [t.images.trusted, 'images'],
        [g.markRead, 'read'],
        [g.receipt, 'receipt'],
        [g.undoNotices, 'undo'],
        [g.afterRemove, 'after'],
      ],
      [
        t.parts.compose,
        'compose',
        g.composeFont,
        g.composeSize,
        g.composeColor,
        [g.composePlain, 'plain'],
        [g.undo, 'undo'],
      ],
    ),
    ...page(
      { section: 'mail', part: 'signatures' },
      [sg.library, 'signature'],
      [sg.assignments, 'signature'],
      [sg.templates, 'templates'],
    ),
    ...page({ section: 'mail', part: 'autoreply' }, [at.reply, 'autoreply']),
    ...page(
      { section: 'mail', part: 'rules' },
      [rt.rules, 'rules'],
      [rt.blocked, 'blocked'],
      [rt.server, 'rules'],
    ),
    ...page({ section: 'mail', part: 'labels' }, [lb.settings.group, 'labels']),
    ...page(
      { section: 'calendar', part: 'calendar' },
      [
        c.prefsTitle,
        'calendar',
        c.timezone,
        c.weekStart,
        c.workHours,
        c.defaultCalendar,
        c.upcoming,
        c.upcomingSource,
      ],
      [c.remindersTitle, 'reminder', c.defaultReminder, c.desktop],
    ),
    ...page({ section: 'calendar', part: 'contacts' }, [ct.title, 'carddav']),
    ...page(
      { section: 'security' },
      [
        sec.login.title,
        null,
        [sec.password.label, 'password'],
        [sec.totp.label, 'totp'],
        [sec.recovery.label, 'totp'],
        [sec.passkeys.title, 'passkey'],
        [sec.address.current, 'recoveryAddress'],
        [sec.events.title, 'journal'],
      ],
      [sec.sessions.title, 'sessions'],
      [sec.lock.title, null, [sec.lock.pin, 'lock'], [sec.lock.delay, 'lock']],
    ),
    ...page(
      { section: 'security' },
      [sec.tokens.title, 'tokens'],
      [pgp.settings.ownTitle, 'pgp'],
      [pgp.settings.ringTitle, 'pgp'],
    ).map((one) => ({ ...one, advanced: true })),
    ...page({ section: 'ai' }, [
      t.sections.ai,
      null,
      [st.enable, 'ai'],
      [st.provider, 'ai'],
      [st.model, 'ai'],
      [st.key, 'ai'],
      [st.translateTo, 'language'],
    ]),
    ...page({ section: 'system', part: 'about' }, [
      t.sections.system,
      null,
      [y.version, 'about'],
      [adv.update, 'about'],
      [y.help, 'about'],
      [y.docs, 'about'],
      [y.issues, 'about'],
      [y.source, 'about'],
      [y.licenses, 'about'],
    ]),
    ...page({ section: 'system', part: 'advanced' }, [
      t.parts.advanced,
      null,
      [adv.syncAll, 'sync'],
      [adv.syncFolders, 'sync'],
      [adv.indexTitle, 'search'],
      [y.diagTitle, 'report'],
    ]),
    ...page({ admin: 'users' }, [t.admin.pages.users, 'users']),
    ...page({ admin: 'signup' }, [ad.signup.mode, 'users'], [ad.signup.pending, 'users']),
    ...page({ admin: 'chat' }, [t.admin.pages.chat, 'users'], [adx.orgs.files, null, adx.orgs.fileSpace]),
    ...page(
      { admin: 'services' },
      [
        ad.ai.title,
        null,
        ...([ad.ai.provider, x.key, x.model, ad.ai.dailyLimit, ad.ai.allowPersonal] as const).map(
          (s): [string, Topic] => [s, 'ai'],
        ),
      ],
      [adx.transcription.title, 'voice', x.state, adx.transcription.service, x.model],
      [adx.chat.title, null, [adx.gif.key, 'links'], [adx.chat.linkPreviews, 'links']],
      [
        adx.microsoft.title,
        'accounts',
        adx.microsoft.returnAddress,
        adx.microsoft.clientId,
        adx.microsoft.secret,
        adx.microsoft.tenant,
      ],
      [sec.tokens.allow, 'tokens'],
    ),
    ...page(
      { admin: 'email' },
      [
        ad.email.title,
        'server',
        ad.email.host,
        ad.email.port,
        ad.email.user,
        ad.email.pass,
        ad.email.fromName,
        ad.email.fromEmail,
      ],
      [ad.email.servers, 'server', ad.email.localAllow, ad.email.plainAllow],
    ),
    ...page({ admin: 'bots' }, [tb.manageTitle, 'users']),
    ...page({ admin: 'health' }, [t.admin.pages.health, 'about']),
    ...page(
      { admin: 'backup' },
      [ad.backup.confirmTitle, null, [ad.backup.password, 'backup']],
      [ad.backup.exportTitle, 'backup'],
      [ad.backup.restoreTitle, 'backup'],
    ),
    ...page({ admin: 'audit' }, [t.admin.pages.audit, 'journal']),
  ];
  return list;
}

/** « Notifications › Pastilles », without saying the same twice. */
export function whereIs(s: Setting): string {
  const steps =
    'admin' in s.place ? [t.admin.title, t.admin.pages[s.place.admin]] : [sectionName(s.place.section)];
  if (s.group !== s.name) steps.push(s.group);
  return [...new Set(steps)].filter((step) => step !== s.name).join(' › ') || (steps[0] ?? '');
}

export function hrefOf({ place }: Setting): string {
  if ('admin' in place) return `/settings/admin/${place.admin}`;
  return `/settings/${place.section}${place.part ? `#${place.part}` : ''}`;
}

const MOST = 12;

/** The settings a search finds, the closest names first. `mayOpen` leaves out the administration someone may not open. */
export function findSettings(query: string, mayOpen: (page: AdminSectionId) => boolean): Setting[] {
  return allSettings()
    .filter((s) => !('admin' in s.place) || mayOpen(s.place.admin))
    .flatMap((s) => {
      const points = score(query, { name: s.name, group: s.group, words: s.topic ? sw.words[s.topic] : '' });
      return points === null ? [] : [{ s, points }];
    })
    .sort((one, two) => one.points - two.points)
    .slice(0, MOST)
    .map(({ s }) => s);
}
