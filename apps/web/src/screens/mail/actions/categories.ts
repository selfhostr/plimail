// The five categories of the server (`MailCategory`), their names and the colour each one is drawn in.
// `primary` is the default and carries no mark in the list.
export const CATEGORY_IDS = ['primary', 'newsletter', 'promotion', 'automated', 'social'] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];

/** Token of the colour of a category's mark. */
export const categoryColor: Record<CategoryId, string> = {
  primary: 'var(--c-ink-3)',
  newsletter: 'var(--c-info)',
  promotion: 'var(--c-advisory)',
  automated: 'var(--c-ink-2)',
  social: 'var(--c-signal)',
};

/** What the server stored, as one of the five; null and anything unknown read as `primary`. */
export function categoryOf(value: string | null | undefined): CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value ?? '') ? (value as CategoryId) : 'primary';
}
