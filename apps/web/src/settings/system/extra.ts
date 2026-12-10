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
  host: (host: string) => `  serveur : ${host}`,
  active: (on: boolean) => `  actif : ${on ? 'oui' : 'non'}`,
  lastSync: (at: string) => `  dernière synchronisation : ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  état : ${state}, mode ${mode}, ${connected ? 'connecté' : 'non connecté'}, ${idling ? 'IDLE actif' : 'IDLE inactif'}`,
  error: (code: string, text: string) => `  erreur : ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  erreur récente : ${at} ${code} ${text}`,
  pageErrors: '== Erreurs de la page ==',
  none: 'aucune',
  address: '[adresse]',
  link: '[lien]',
  masked: '[masqué]',
});
