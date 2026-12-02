import { createTestDatabase } from '@plimail/lab';

// Global setup of `test:lab`: every run gets a database of its own, so runs in parallel never share rows.
// The test files read PLIMAIL_TEST_DATABASE_URL, which this sets before the workers start.
export default async function setup(): Promise<() => Promise<void>> {
  const database = await createTestDatabase('imap_lab');
  process.env.PLIMAIL_TEST_DATABASE_URL = database.url;
  return () => database.drop();
}
