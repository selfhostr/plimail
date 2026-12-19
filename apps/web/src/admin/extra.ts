// What the administration screens say that strings.ts does not.
import { defineStrings } from '../i18n/core.ts';

export const adx = defineStrings('admin.extra.adx', {
  notConnected: 'Non connecté',
  transcription: {
    title: 'Modèle de transcription',
    hint: 'Les notes vocales de Discussions sont transcrites par un service de reconnaissance vocale compatible OpenAI. Sans lui, elles s’envoient et s’écoutent, mais restent sans texte. Par défaut, le compte IA de l’instance sert quand son fournisseur parle le protocole OpenAI.',
    baseUrl: 'Adresse du service',
    baseUrlHint:
      'Une adresse https publique, par exemple https://api.openai.com/v1 ou votre serveur Whisper. Vide : l’environnement du serveur, puis le compte IA de l’instance.',
    model: 'Modèle',
    modelHint: 'Le modèle de transcription demandé au service. Vide : le modèle par défaut.',
    key: 'Clé API',
    keyHint: 'Envoyée au service de transcription seulement, jamais affichée de nouveau.',
    viaOwn: 'Service propre à l’instance',
    viaEnvironment: 'Service de l’environnement du serveur',
    viaInstance: 'Compte IA de l’instance',
    viaNone: 'Aucun service : les notes vocales ne sont pas transcrites',
    ready: 'Actif',
    notReady: 'Inactif',
    invalidUrl: 'L’adresse doit être une URL https sur un hôte public.',
    failed: 'Le réglage n’a pas pu être enregistré.',
    keyNone: 'Aucune clé enregistrée',
  },
});
