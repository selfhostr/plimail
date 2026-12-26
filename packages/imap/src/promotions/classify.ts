// Whether a mail is advertising, for the Promotions folder (specs/api/promotions.md#what-is-filed). Pure, and apart from
// the five categories on purpose: a real advert is nearly always `newsletter` or `automated` there. Two signs are needed,
// sent in bulk and commercial, and any doubt says no: an advert left in the inbox costs a glance, an invoice filed with
// the adverts costs a reminder fee. Languages of the app: French, English, German, Italian.
import { BUILTIN_SOCIAL_SETS, SHIPPING_DOMAINS } from '../categories/classify.ts';

/** Lower case, without accents, one kind of quote, dash and space, so that each word is written once below. */
export function plainText(value: string): string {
  return value
    .slice(0, 500)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[‘’‛`´]/g, "'")
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const any = (...parts: string[]) => new RegExp(`(?<![a-z0-9])(?:${parts.join('|')})(?![a-z0-9])`);
const MONEY = String.raw`(?:chf|francs?|franken|franchi|frs?\.?|sfr\.?|€|eur|euros?|£|\$|usd|gbp)`;

/** Shop talk that holds an order or a delivery word without being about one. Taken out before the protection below. */
const SHOP_TALK = new RegExp(
  any(
    '(?:prochaine|premiere|nouvelle|toute) commande',
    String.raw`prochain achat|premier achat|des \d+ ${MONEY} d'achats?`,
    '(?:livraison|expedition|retour)s? (?:gratuite?s?|offerte?s?)|frais de (?:port|livraison) offerts',
    '(?:next|first|entire|any|every) (?:order|purchase)|orders? over|order (?:now|today)',
    'free (?:(?:express|standard|worldwide) )?(?:shipping|delivery|returns?)',
    '(?:nachste[nr]?|erste[nr]?|gesamte[nr]?|jede) (?:bestellung|einkauf)|jetzt bestellen',
    String.raw`(?:gratis|kostenlose[rn]?)[- ]?(?:versand|lieferung)|versandkostenfrei\w*`,
    '(?:prossimo|primo) (?:ordine|acquisto)|(?:spedizione|consegna) gratuita|spedizioni gratuite',
  ).source,
  'g',
);

/**
 * What must never leave the inbox, whoever sends it: orders, deliveries, invoices, tickets, appointments, contracts,
 * sign-in codes and what is asked about an account.
 */
const PROTECTED: readonly RegExp[] = [
  // sign-in and account
  any(
    'mots? de passe|password|passwort|kennwort|passcode|otp|m?tan|2fa',
    '(?:anmelde|sicherheits|bestatigungs|zugangs|einmal|verifizierungs|verifikations|aktivierungs|login)-?(?:code|pin)s?',
    String.raw`(?:confirm|verif|authentif|identif|activat|bestatig|verifizier|aktivier|conferm|autentic|attivazion)\w*`,
    String.raw`(?:security|securite|sicherheits?|sicurezza)\w*|sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|anmeldung|connexion|accesso`,
  ),
  /(?<![a-z])(?:codes?|codice|codici|pin)(?![a-z]).{0,24}(?<![a-z])(?:acces|access|unique|one-time|usage unique|zugang)(?![a-z])/,
  // « 482913 is your code », « code : 482 913 », but not « code de 20 francs » nor « 20 % code »
  /(?<![\d.,])\d{3}[ -]?\d{1,5}(?![\d%.,]).{0,24}(?<![a-z])(?:code|codice|pin)(?![a-z])/,
  /(?<![a-z])(?:code|codice|pin)(?: (?:est|is|ist|e|lautet))? ?:? ?\d{3}[ -]?\d{1,5}(?![\d%.,])(?! ?(?:chf|fr|€|eur|\$|£))/,
  // orders and deliveries
  any(
    String.raw`commandes?|achats?|orders?|purchases?|bestellung(?:en)?|bestell\w*|auftrag\w*|ordin[ei]|acquist[oi]`,
    String.raw`livraisons?|livree?s? (?:le|demain|aujourd'hui)|(?:ete|est|sera|bien) livree?|expedi\w+|colis|en route|en chemin`,
    String.raw`deliver\w*|shipped|shipping|shipments?|parcels?|package|tracking|on its way|dispatched`,
    String.raw`lieferung\w*|geliefert|zugestellt|zustellung|versand\w*|versendet|paket\w*|sendung\w*|unterwegs`,
    String.raw`spedizion[ei]|spedit[oai]|consegn\w+|pacco|pacchi|in arrivo`,
  ),
  // money owed, paid or moved
  any(
    String.raw`factur\w*|recus?|paiements?|payee?s?|rembours\w*|prelevements?|releves?|echeances?|virements?|devis|contrats?`,
    'soldes? (?:de|du|des) (?:mon|votre|vos|compte|comptes|carte|points)|solde|quittances?|impots?|fiches? de (?:paie|salaire)',
    String.raw`invoices?|receipts?|bills?|billing|payments?|paid|refund\w*|statements?|balance|quotes?|quotation|contracts?|payslip|overdue|tax`,
    String.raw`\w*rechnung(?:en)?|quittung\w*|\w*zahlung\w*|mahnung\w*|beleg\w*|uberweisung\w*|lastschrift\w*|kontoauszug|lohn\w*|steuer\w*|vertrag\w*|offerte (?:nr|nummer)|angebots?(?: ?- ?| )?(?:nr|nummer)\.?`,
    'fattur[ae]|ricevut[ae]|pagament[oi]|rimbors[oi]|bonific[oi]|scadenz[ae]|addebit[oi]|estratto conto|saldo|preventiv[oi]|contratt[oi]|busta paga',
    String.raw`abonnements?|subscriptions?|abbonament[oi]|renouvel\w*|renew\w*|verlanger\w*|rinnov\w*`,
  ),
  // tickets, travel, appointments
  any(
    String.raw`billets?|\w*tickets?|e-?ticket\w*|bigliett[oi]|fahrkarte\w*|bordkarte\w*|carte d'embarquement|boarding|embarquement|check-?in`,
    String.raw`reservations?|bookings?|itinerar\w*|itineraire|buchung\w*|reservierung\w*|prenotazion[ei]`,
    String.raw`rendez-?vous|rdv|convocation|appointments?|meetings?|\w*termins?|(?:ihre|deine) termine|terminen|terminerinnerung|appuntament[oi]|visita`,
  ),
  // a reference number: « n° 48213 », « #A-20391 », « Nr. 2026-118 »
  /(?:\bn ?[°o]\.?|\bnr\.?|\bno\.|\bnum(?:ero|ber)?\.?|\bnummer|\bref\.?|\breference|#) ?:? ?[a-z]{0,4}[- ]?\d[\d-]{3,}/,
];

/** Whether the subject says that the mail is about something of the person's own: it stays in the inbox. */
export function isProtectedSubject(subject: string): boolean {
  const text = plainText(subject).replace(SHOP_TALK, ' ');
  return PROTECTED.some((re) => re.test(text));
}

/** Who writes from an address that only ever serves orders, invoices or accounts. */
const SERVICE_ADDRESS =
  /^(?:[a-z0-9._+-]*[._+-])?(?:invoices?|billing|factur\w*|compta\w*|rechnung\w*|buchhaltung|fattur\w*|orders?|commandes?|bestell\w*|ordini|security|securite|sicherheit|sicurezza|accounts?|verif\w*|tracking|shipping|shipment|delivery|livraison|versand|spedizioni|tickets?|billetterie|booking|reservations?)(?:[._+-][a-z0-9._+-]*)?@/;

export function isProtectedSender(address: string): boolean {
  const from = address.trim().toLowerCase();
  const domain = from.slice(from.lastIndexOf('@') + 1);
  return SERVICE_ADDRESS.test(from) || SHIPPING_DOMAINS.has(domain);
}

/** Banks, insurers, schools, associations, authorities: they write in bulk and sell little. Never guessed as adverts. */
const INSTITUTION = any(
  String.raw`\w*banks?|\w*banques?|\w*banken|banca|banche|sparkasse\w*|raiffeisen\w*|caisse|credit (?:union|agricole|mutuel|suisse)|postfinance`,
  String.raw`assurances?|insurance|\w*versicherung\w*|assicurazion[ei]|mutuelle|krankenkasse\w*`,
  String.raw`ecoles?|schools?|\w*schulen?|scuol[ae]|colleges?|lycee|gymnas\w*|kindergarten|creche|universi\w*|hochschule\w*|parents d'eleves|eltern\w*|genitori`,
  String.raw`associations?|asso|asbl|\w*verein\w*|associazion[ei]|charity|foundation|fondation|\w*stiftung\w*|fondazione|ong|ngo|paroisse|parish|\w*kirche\w*|parrocchia|\w*club`,
  String.raw`commune|mairie|prefecture|canton|\w*gemeinde\w*|kanton\w*|stadt|comune|council|government|ministere|ministry|\w*amt|police|polizei|polizia`,
  String.raw`hopital|hospital|clinique|clinic|klinik\w*|spital|ospedale|cabinet|praxis|pharmacie`,
);
const INSTITUTION_DOMAIN = /\.(?:edu|gov|mil|ac|gouv|gv|gob)(?:\.[a-z]{2,3})?$|(?:^|\.)admin\.ch$/;
const INSTITUTION_SUBJECT = any(
  String.raw`assemblee generale|cotisations?|benevol\w*|dons?|collecte|eleves?|classe|inscriptions?|rentree scolaire|remise des`,
  String.raw`annual meeting|membership|volunteer\w*|donat\w*|fundrais\w*|pupils?|students' union|enrol\w*|graduation`,
  String.raw`\w*versammlung|mitglied\w*|spenden?\w*|freiwillige\w*|schuler\w*|elternabend|anmeldefrist`,
  String.raw`assemblea|quota (?:sociale|associativa)|volontari\w*|donazion[ei]|alunn[oi]|iscrizion[ei]`,
);

/** A job offer is an « offer » and a stock that falls « -12 % » is not a sale. */
const NOT_A_SHOP = any(
  String.raw`emplois?|carrieres?|recrut\w*|candidat\w*|salaires?|jobs?|careers?|hiring|vacanc(?:y|ies)|salary|offer letter|\w*stellen?\w*|bewerb\w*|karriere|lavoro|candidatur\w*|assunzion\w*`,
  String.raw`bourse|inflation|smi|cac|dax|nasdaq|dow jones|taux|actionnaires?|chomage|recule\w*|chute\w*|perd(?:ent)?|plonge\w*`,
  String.raw`stock market|shares|shareholders?|unemployment|interest rates?|plunge\w*|slump\w*|falls?|earnings`,
  String.raw`borse|aktien\w*|arbeitslos\w*|zinsen|umsatz\w*|sinkt|sinken|fallt|borsa|azioni|disoccupazione|crolla\w*|tassi`,
  // the class of a year, the closing of a company
  String.raw`promotion \d{4}|liquidation judiciaire|liquidazione giudiziale`,
);

const PERCENT = String.raw`\d{1,2} ?(?:%|pour ?cent|percent|prozent|per cento)`;
const SEASON =
  '(?:summer|winter|spring|autumn|fall|holiday|christmas|easter|flash|final|clearance|mid-season|end of season|big|mega|private|anniversary|sommer|fruhlings|herbst|weihnachts|oster|super|jubilaums|lager)';

/** Said by shops and hardly by anybody else. */
const COMMERCIAL: readonly RegExp[] = [
  // « -20 % », « 20 % off », « 20 % de réduction », « bis zu 50 % »
  new RegExp(String.raw`(?:^|[\s(\[:!|*])- ?${PERCENT}`),
  new RegExp(
    String.raw`(?<![\d.,])${PERCENT} (?:off|discount|de (?:reduction|remise|rabais|rabatt)|en moins|offerts?|rabatt|reduziert|gunstiger|di (?:sconto|riduzione)|sconto|auf (?:alles|alle|das|die|den)|su (?:tutto|tutti|tutte)|sur (?:tout|toute|toutes|tous|nos|une|votre|la|le|les))(?![a-z])`,
  ),
  new RegExp(
    String.raw`(?<![a-z])(?:jusqu'a|up to|bis zu|fino al?|save|economisez|sparen sie|spare|risparmia(?: il)?|rabais de|remise de|reduction de|sconto del) -?${PERCENT}`,
  ),
  // « code de 20 francs », « 10 CHF de réduction », « CHF 10 Rabatt », « £5 off »
  new RegExp(
    String.raw`(?<![a-z])(?:code|bon|cheque|codice|buono|voucher|gutschein) (?:cadeau )?(?:de|d'une valeur de|da|di|uber|von|worth|for) (?:${MONEY} ?)?\d{1,4}`,
  ),
  new RegExp(
    String.raw`(?:\d{1,4} ?${MONEY}|${MONEY} ?\d{1,4})(?:\.-)? (?:de (?:reduction|remise|rabais)|offerts?|off|discount|rabatt|geschenkt|gunstiger|di sconto|in regalo)(?![a-z])`,
  ),
  any(
    'soldes|promos?|promotions|en promotion|promotions? (?:speciale|exceptionnelle|flash|de la semaine|du mois)|(?:code|codes) (?:promo|promotionnels?|de reduction|avantage|cadeau)',
    "bons? (?:de reduction|d'achat|plans?)|(?:super |bonnes )?offres? (?:speciales?|exclusives?|flash|limitees?|exceptionnelles?|promotionnelles?|du (?:jour|mois|moment|week-end)|de (?:la semaine|lancement|bienvenue|noel|printemps|rentree))",
    'ventes? (?:privees?|flash)|prix (?:casses|reduits|chocs?|barres|mini)|destockage|liquidation(?: totale)?|remises? exceptionnelles?|deuxieme (?:article )?(?:offert|a moitie prix)',
    "black ?friday|cyber ?monday|cyber ?week|singles'? day|boxing day sales?",
  ),
  any(
    String.raw`${SEASON}[- ]?sales?|sales? (?:ends?|starts?|is on|now on|extended|now live|preview)|on sale|our sale`,
    '(?:promo|discount|coupon|voucher) codes?|coupons?|vouchers?|discounts?|discounted|clearance|price drops?|reduced prices',
    "(?:special|exclusive|limited[- ]time|member) offers?|(?:flash|hot|best|great|weekly|today's|daily) deals?|deals? of the (?:day|week)|buy one,? get one|bogo|half price",
  ),
  any(
    String.raw`rabatte?|rabatt(?:code|aktion)\w*|gutscheine?|gutscheincodes?|gutscheinaktion|sonder(?:angebot|aktion|preis|rabatt)\w*|aktions(?:preis|code|woche|tage)\w*`,
    String.raw`aktionen der woche|angebote? (?:der woche|des (?:tages|monats))|wochenangebote?|(?:top|exklusive|exklusives|unsere) angebote?|schnappchen|ausverkauf|raumungsverkauf|(?:sommer|winter)?schlussverkauf|tiefpreis\w*|preis(?:sturz|knaller|hit)\w*|stark reduziert|jetzt reduziert`,
  ),
  /(?:^|[\s!|])sale(?: ?[:!|]| -|$)/,
  any(
    'saldi|scont[oi]|scontat[oiae]|codic[ei] (?:sconto|promo|promozionali?)|buon[oi] (?:sconto|acquisto)|promozioni|in promozione|promozione (?:speciale|esclusiva|lampo)',
    'offert[ae] (?:special[ei]|esclusiv[ae]|lampo|limitat[ae]|imperdibil[ei]|del (?:giorno|mese|momento)|della settimana)|svendit[ae]|sottocosto|prezzi (?:bassi|pazzi|ridotti)|vendit[ae] (?:privat[ae]|flash)|fuori tutto|a meta prezzo',
  ),
];

/** Shop words that a paper, a museum or a charity uses too: not enough alone, enough with the header of a campaign. */
const COMMERCIAL_WEAK = any(
  'nouvelles? collections?|offres?|derniere chance|livraisons? (?:gratuites?|offertes?)|frais de port offerts|idees? cadeaux?|cadeau offert',
  'new (?:collection|arrivals)|offers?|last chance|free shipping|free delivery|gift (?:guide|ideas)|shop now|just dropped',
  'neue kollektion|angebote?|letzte chance|versandkostenfrei|gratis ?versand|geschenkideen|jetzt shoppen',
  'nuova collezione|nuovi arrivi|offert[ae]|ultima (?:occasione|possibilita)|spedizione gratuita|idee regalo',
);

export type PromotionMail = {
  subject: string;
  fromEmail: string;
  fromName: string;
  /** Sent in bulk: `messages.is_bulk`, or a `List-Unsubscribe`. */
  bulk: boolean;
};

/**
 * `sure`: advertising. `maybe`: advertising when the mail also carries the header of a mailing campaign
 * (`isCampaign`), which the caller reads only then. Null: not advertising, or nobody can tell.
 */
export function isPromotion(mail: PromotionMail): 'sure' | 'maybe' | null {
  if (!mail.bulk) return null;
  const subject = plainText(mail.subject);
  if (!subject || isProtectedSubject(mail.subject) || isProtectedSender(mail.fromEmail)) return null;
  const from = mail.fromEmail.trim().toLowerCase();
  const domain = from.slice(from.lastIndexOf('@') + 1);
  if (BUILTIN_SOCIAL_SETS.developer_platforms?.includes(domain)) return null;
  if (INSTITUTION_DOMAIN.test(domain) || INSTITUTION.test(plainText(mail.fromName))) return null;
  if (INSTITUTION.test(domain.replace(/\.[^.]*$/, '').replace(/[.-]/g, ' '))) return null;
  if (INSTITUTION_SUBJECT.test(subject) || NOT_A_SHOP.test(subject)) return null;
  if (COMMERCIAL.some((re) => re.test(subject))) return 'sure';
  return COMMERCIAL_WEAK.test(subject) ? 'maybe' : null;
}

const CAMPAIGN_HEADERS = [
  'x-campaign-id',
  'x-campaign',
  'x-campaignid',
  'x-mailchimp-campaign-id',
  'x-mc-user',
  'x-marketo-track',
  'x-salesforce-emailid',
  'x-klaviyo-campaign-id',
  'x-hubspot-email-id',
  'x-mailer-campaign',
];

/** Read from the server just before a mail is filed, beside its structure. */
export const EVIDENCE_HEADERS: readonly string[] = [
  ...CAMPAIGN_HEADERS,
  'auto-submitted',
  'content-type',
  'list-post',
  'in-reply-to',
  'references',
  'x-github-reason',
  'x-gitlab-project-id',
];

export const isCampaign = (fields: ReadonlyMap<string, string>): boolean =>
  CAMPAIGN_HEADERS.some((h) => Boolean(fields.get(h)));

/** A discussion list, an answer, an invitation or the message of a machine: not advertising, whatever the subject says. */
export function headersForbid(fields: ReadonlyMap<string, string>): boolean {
  const post = (fields.get('list-post') ?? '').trim().toLowerCase();
  if (post && !post.startsWith('no')) return true;
  const auto = (fields.get('auto-submitted') ?? '').trim().toLowerCase();
  if (auto && auto !== 'no') return true;
  if (
    /text\/calendar|application\/ics|multipart\/(?:report|encrypted)/i.test(fields.get('content-type') ?? '')
  )
    return true;
  return ['in-reply-to', 'references', 'x-github-reason', 'x-gitlab-project-id'].some((h) =>
    Boolean(fields.get(h)),
  );
}

type Part = {
  type?: string | undefined;
  disposition?: string | undefined;
  childNodes?: Part[] | undefined;
};

/**
 * Whether the mail carries anything but its text and the pictures of it. Stricter than the paperclip of the list, which
 * leaves out an invoice sent inline. No structure at all: true, nobody can tell.
 */
export function carriesFile(structure: Part | undefined): boolean {
  if (!structure) return true;
  if (structure.disposition?.toLowerCase() === 'attachment') return true;
  if (structure.childNodes?.length) return structure.childNodes.some(carriesFile);
  const type = (structure.type ?? '').toLowerCase();
  return !(/^text\/(?:plain|html|x-amp-html)$/.test(type) || type.startsWith('image/'));
}
