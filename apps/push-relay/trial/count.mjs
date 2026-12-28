// Counts the registrations of /data/relay.sqlite, which relays may have open.
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/data/relay.sqlite', { readOnly: true });
console.log(db.prepare('SELECT count(*) AS n FROM registrations').get().n);
