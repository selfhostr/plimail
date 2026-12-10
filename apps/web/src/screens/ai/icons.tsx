// The sparkle of docs/design/Main.dc.html and Ecrire.dc.html, in the two sizes of the mockups.
export function IconSparkle({ size = 'md' }: { size?: 'md' | 'sm' }) {
  const px = size === 'md' ? 18 : 14;
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 'md' ? 1.6 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </svg>
  );
}

/** A speech bubble: the conversation with the assistant, beside its sparkle. */
export function IconChat({ size = 'md' }: { size?: 'md' | 'sm' }) {
  const px = size === 'md' ? 18 : 14;
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 'md' ? 1.6 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M20 12.5a7.5 7.5 0 0 1-11.2 6.5L4 20l1.1-4.4A7.5 7.5 0 1 1 20 12.5z" />
    </svg>
  );
}
