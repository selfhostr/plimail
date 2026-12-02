import { describe, expect, it } from 'vitest';
import { REPAIR_RETRY_MS } from './body.ts';
import { MailRuntime, REPAIR_FAILED_MAX } from './context.ts';

describe('MailRuntime failed body repairs', () => {
  it('holds a failure for REPAIR_RETRY_MS, then forgets it', () => {
    let t = 1_000_000;
    const rt = new MailRuntime(() => t);
    expect(rt.repairFailedRecently('m1')).toBe(false);
    rt.noteRepairFailed('m1');
    t += REPAIR_RETRY_MS - 1;
    expect(rt.repairFailedRecently('m1')).toBe(true);
    t += 1;
    expect(rt.repairFailedRecently('m1')).toBe(false);
    expect(rt.repairFailedCount).toBe(0);
  });

  it('drops expired failures as new ones arrive', () => {
    let t = 1_000_000;
    const rt = new MailRuntime(() => t);
    for (let i = 0; i < 100; i++) rt.noteRepairFailed(`old${i}`);
    t += REPAIR_RETRY_MS;
    rt.noteRepairFailed('fresh');
    expect(rt.repairFailedCount).toBe(1);
    expect(rt.repairFailedRecently('fresh')).toBe(true);
  });

  it('keeps at most REPAIR_FAILED_MAX, oldest first out', () => {
    const rt = new MailRuntime(() => 5);
    for (let i = 0; i <= REPAIR_FAILED_MAX; i++) rt.noteRepairFailed(`m${i}`);
    expect(rt.repairFailedCount).toBe(REPAIR_FAILED_MAX);
    expect(rt.repairFailedRecently('m0')).toBe(false);
    expect(rt.repairFailedRecently(`m${REPAIR_FAILED_MAX}`)).toBe(true);
  });
});
