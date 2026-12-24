import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import d from './CalendarManage.module.css';
import { writeError } from './errors.ts';
import type { SharedWithMeT } from './localRoutes.ts';
import { tc } from './moreStrings.ts';
import { useAnswerShare, useLeaveShare, useSharedWithMe } from './shareQueries.ts';

/** The owner's name is free text: what they proved, or the user name they sign in with, is always beside it. */
function ownerOf(c: SharedWithMeT): string {
  const who = c.ownerEmailVerified === false ? tc.share.userName(c.ownerEmail) : c.ownerEmail;
  return c.ownerName ? `${c.ownerName} (${who})` : who;
}

/** The calendars others share with the user: to accept or decline when pending, to stop following when active. */
export function SharedWithMe() {
  const shared = useSharedWithMe();
  const answer = useAnswerShare();
  const leave = useLeaveShare();
  const [error, setError] = useState<string | null>(null);
  const list = shared.data?.calendars ?? [];
  if (list.length === 0) return null;

  const run = async (job: Promise<unknown>) => {
    setError(null);
    try {
      await job;
    } catch (err) {
      setError(writeError(err) || tc.share.answerFailed);
    }
  };

  return (
    <section aria-label={tc.share.sharedWithMe}>
      <div className={d.sharedHead}>
        <p aria-hidden="true" className={d.sharedHeading}>
          {tc.share.sharedWithMe}
        </p>
      </div>
      <ul className={d.sharedList}>
        {list.map((c) => (
          <li key={c.id} className={d.shared}>
            <span aria-hidden="true" className={d.swatchDot} style={{ background: c.color }} />
            <span className={d.sharedName}>
              <span>{c.name}</span>
              <span className={d.muted}>{tc.share.by(ownerOf(c))}</span>
            </span>
            {c.status === 'pending' ? (
              <span className={d.answers}>
                <AriaButton
                  className={d.mini}
                  isDisabled={answer.isPending}
                  onPress={() => void run(answer.mutateAsync({ id: c.id, accept: true }))}
                >
                  {tc.share.accept}
                </AriaButton>
                <AriaButton
                  className={d.mini}
                  isDisabled={answer.isPending}
                  onPress={() => void run(answer.mutateAsync({ id: c.id, accept: false }))}
                >
                  {tc.share.decline}
                </AriaButton>
              </span>
            ) : (
              <>
                <span className={d.tag}>{c.permission === 'write' ? tc.share.write : tc.share.read}</span>
                <AriaButton
                  className={d.more}
                  aria-label={tc.share.leave(c.name)}
                  isDisabled={leave.isPending}
                  onPress={() => void run(leave.mutateAsync(c.id))}
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </AriaButton>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className={d.error}>
          {error}
        </p>
      )}
    </section>
  );
}
