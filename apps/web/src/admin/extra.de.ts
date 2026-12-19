import type { Shape } from '../i18n/core.ts';
import type { adx as fr } from './extra.ts';

export const adx: Shape<typeof fr> = {
  notConnected: 'Nicht verbunden',
  transcription: {
    title: 'Transkriptionsmodell',
    hint: 'Sprachnachrichten im Chat werden von einem OpenAI-kompatiblen Spracherkennungsdienst transkribiert. Ohne Dienst werden sie trotzdem gesendet und abgespielt, haben aber keinen Text. Standardmäßig wird das KI-Konto der Instanz verwendet, wenn sein Anbieter das OpenAI-Protokoll spricht.',
    baseUrl: 'Adresse des Dienstes',
    baseUrlHint:
      'Eine öffentliche https-Adresse, zum Beispiel https://api.openai.com/v1 oder Ihr eigener Whisper-Server. Leer: die Serverumgebung, dann das KI-Konto der Instanz.',
    model: 'Modell',
    modelHint: 'Das beim Dienst angefragte Transkriptionsmodell. Leer: das Standardmodell.',
    key: 'API-Schlüssel',
    keyHint: 'Wird nur an den Transkriptionsdienst gesendet und nie wieder angezeigt.',
    viaOwn: 'Eigener Dienst der Instanz',
    viaEnvironment: 'Dienst aus der Serverumgebung',
    viaInstance: 'KI-Konto der Instanz',
    viaNone: 'Kein Dienst: Sprachnachrichten werden nicht transkribiert',
    ready: 'Aktiv',
    notReady: 'Inaktiv',
    invalidUrl: 'Die Adresse muss eine https-URL auf einem öffentlichen Host sein.',
    failed: 'Die Einstellung konnte nicht gespeichert werden.',
    keyNone: 'Kein Schlüssel gespeichert',
  },
};
