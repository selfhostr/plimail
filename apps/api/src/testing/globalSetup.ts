// Runs once before the test files. Without it, the first test of a file built the migrated database inside its
// own 20 s (testing/db.ts), every worker at once after a change of the sources, and timed out on a busy machine.
import { prepareTestDbTemplate } from './db.ts';

export default prepareTestDbTemplate;
