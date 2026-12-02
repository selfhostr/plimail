// @plimail/carddav: CardDAV client library. Discovery, address book listing, incremental sync
// (sync-collection, falling back to ctag and etags), conditional writes and deletes, vCard 3.0 and
// 4.0, recipient suggestions. No route here: apps/api wires it.

export * from './carddavClient.ts';
export * from './errors.ts';
export * from './suggest.ts';
export * from './vcard.ts';
export { type AddressBook, type FetchedCard, hrefKey } from './xml.ts';
