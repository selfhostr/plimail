export const pt = {
  causes: {
    blocked: 'Notifiche bloccate: consentile nelle impostazioni del sito, a sinistra dell’indirizzo.',
    dismissed: 'La domanda del browser è rimasta senza risposta. Riprova e scegli «Consenti».',
    service: 'Il servizio di notifiche di questo browser non risponde: è disattivato o bloccato dalla rete.',
    brave:
      'Brave disattiva il suo servizio di notifiche per impostazione predefinita. All’indirizzo brave://settings/privacy attiva «Usa i servizi Google per la messaggistica push», poi riavvia Brave.',
    unsupported: 'Questo browser non gestisce le notifiche push, o non in una finestra privata.',
    browser: 'Questo browser ha rifiutato l’abbonamento alle notifiche.',
    not_configured:
      'Il push non è configurato su questo server: chiedi all’amministratore di definire le chiavi VAPID.',
    session: 'La sessione è scaduta. Accedi di nuovo, poi riprova.',
    refused: 'Il server ha rifiutato di registrare questo browser.',
    server: 'Il server non ha potuto registrare questo browser. Riprova tra un momento.',
    offline: 'Il server non è raggiungibile. Controlla la connessione, poi riprova.',
    disable: 'Impossibile disattivare le notifiche. Riprova tra un attimo.',
  },
  whileOpen: 'Intanto Plimail ti avvisa su questo computer finché è aperto in una scheda.',
  detail: (name: string) => `Errore: ${name}`,
  copy: 'Copia l’indirizzo',
  copied: 'Indirizzo copiato',
  retry: 'Riprova',
  close: 'Chiudi',
  card: {
    one: 'Nuovo messaggio',
    many: (count: number) => `${count} nuovi messaggi`,
    mention: 'Sei stato menzionato',
  },
};
