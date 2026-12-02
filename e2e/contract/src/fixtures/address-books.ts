import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

// New V1.1 routes (remote CardDAV address books): the old backend has none. Against the new backend the cases
// stay off the network: lists, unknown ids and refused bodies. The lab test apps/api/test/remoteDav.lab.test.ts
// runs the full round trip against Radicale.
const NEW = 'new route: the old backend has no CardDAV client';
const ETAG = { etag: '"x"' };

/** Fixtures of the address book routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'addressBooks.listAccounts': { legacySkip: NEW },
  'addressBooks.addAccount': {
    name: 'missing fields',
    body: { serverUrl: '' },
    expectStatus: 400,
    legacySkip: NEW,
  },
  'addressBooks.updateAccount': {
    params: { id: NO_ID },
    body: { name: 'x' },
    expectStatus: 404,
    legacySkip: NEW,
  },
  'addressBooks.syncAccount': { params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  'addressBooks.removeAccount': { params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  'addressBooks.list': { legacySkip: NEW },
  'addressBooks.listContacts': { params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  'addressBooks.getContact': { params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  'addressBooks.createContact': {
    params: { id: NO_ID },
    body: { formattedName: 'Contract' },
    expectStatus: 404,
    legacySkip: NEW,
  },
  'addressBooks.updateContact': { params: { id: NO_ID }, body: ETAG, expectStatus: 404, legacySkip: NEW },
  'addressBooks.deleteContact': { params: { id: NO_ID }, query: ETAG, expectStatus: 404, legacySkip: NEW },
  'addressBooks.exportContacts': { params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  'addressBooks.importContacts': {
    params: { id: NO_ID },
    body: { vcf: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Contract\r\nEND:VCARD\r\n' },
    expectStatus: 404,
    legacySkip: NEW,
  },
  'addressBooks.suggest': { query: { q: 'contract' }, legacySkip: NEW },
});
