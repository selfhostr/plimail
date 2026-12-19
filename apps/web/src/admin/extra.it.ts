import type { Shape } from '../i18n/core.ts';
import type { adx as fr } from './extra.ts';

export const adx: Shape<typeof fr> = {
  notConnected: 'Non connesso',
  transcription: {
    title: 'Modello di trascrizione',
    hint: 'Le note vocali di Chat sono trascritte da un servizio di riconoscimento vocale compatibile con OpenAI. Senza, si inviano e si ascoltano comunque, ma restano senza testo. Per impostazione predefinita si usa l’account IA dell’istanza quando il suo fornitore parla il protocollo OpenAI.',
    baseUrl: 'Indirizzo del servizio',
    baseUrlHint:
      'Un indirizzo https pubblico, ad esempio https://api.openai.com/v1 o il vostro server Whisper. Vuoto: l’ambiente del server, poi l’account IA dell’istanza.',
    model: 'Modello',
    modelHint: 'Il modello di trascrizione richiesto al servizio. Vuoto: il modello predefinito.',
    key: 'Chiave API',
    keyHint: 'Inviata solo al servizio di trascrizione, mai più mostrata.',
    viaOwn: 'Servizio proprio dell’istanza',
    viaEnvironment: 'Servizio dell’ambiente del server',
    viaInstance: 'Account IA dell’istanza',
    viaNone: 'Nessun servizio: le note vocali non sono trascritte',
    ready: 'Attivo',
    notReady: 'Inattivo',
    invalidUrl: 'L’indirizzo deve essere un URL https su un host pubblico.',
    failed: 'Impossibile salvare l’impostazione.',
    keyNone: 'Nessuna chiave salvata',
  },
};
