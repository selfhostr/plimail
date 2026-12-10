// The diagnostic report (diagnostics.ts): the text a user pastes into a bug report.
import { defineStrings } from '../../i18n/core.ts';

export const dg = defineStrings('settings.system.extra.dg', {
  title: 'Rapport de diagnostic Plimail',
  generated: (at: string) => `Généré le ${at}`,
  versions: '== Versions ==',
  web: (version: string) => `Application web : ${version}`,
  server: (version: string) => `Serveur : ${version}`,
  unknown: 'inconnu',
  browser: (ua: string) => `Navigateur : ${ua}`,
  language: (code: string) => `Langue : ${code}`,
  accounts: (n: number) => `== Comptes (${n}) ==`,
  account: (n: number, name: string) => `Compte ${n} : ${name}`,
  noRef: 'sans pseudonyme',
  provider: (name: string) => `  fournisseur : ${name}`,
  active: (on: boolean) => `  actif : ${on ? 'oui' : 'non'}`,
  lastSync: (at: string) => `  dernière synchronisation : ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  état : ${state}, mode ${mode}, ${connected ? 'connecté' : 'non connecté'}, ${idling ? 'IDLE actif' : 'IDLE inactif'}`,
  error: (code: string, text: string) => `  erreur : ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  erreur récente : ${at} ${code} ${text}`,
  pageErrors: '== Erreurs de la page ==',
  serverTitle: '== Serveur ==',
  serverUnavailable: 'partie serveur indisponible',
  node: (node: string, uptime: number) => `Node : ${node}, en marche depuis ${uptime} s`,
  database: (state: string, latest: string, count: number) =>
    `Base de données : ${state}, migration ${latest} (${count})`,
  databaseOk: (ms: number | null) => `ok (${ms ?? '?'} ms)`,
  databaseDown: 'ne répond pas',
  totals: (accounts: number, folders: number, messages: number, flags: number) =>
    `Total : ${accounts} comptes, ${folders} dossiers, ${messages} messages en cache, ${flags} changements de drapeau en attente`,
  serverAccount: (ref: string, provider: string, oauth: boolean, on: boolean) =>
    `Compte ${ref} : ${provider}, ${oauth ? 'OAuth' : 'mot de passe'}, ${on ? 'actif' : 'désactivé'}`,
  serverEngine: (state: string, mode: string, connected: boolean, idling: boolean, problem: boolean) =>
    `  moteur : ${state}, mode ${mode}, ${connected ? 'connecté' : 'non connecté'}, ${idling ? 'IDLE actif' : 'IDLE inactif'}${problem ? ', problème signalé' : ''}`,
  serverSync: (age: number | null, folders: number, messages: number, flags: number) =>
    `  dernière synchronisation il y a ${age ?? '?'} s, ${folders} dossiers, ${messages} messages, ${flags} drapeaux en attente`,
  savedError: (code: string) => `  erreur enregistrée : ${code}`,
  recentErrors: (list: string) => `  erreurs récentes : ${list}`,
  none: 'aucune',
  address: '[adresse]',
  link: '[lien]',
  masked: '[masqué]',
});
