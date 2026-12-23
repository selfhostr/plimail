/**
 * The assistant itself, wherever it stands: a bubble with a star. A file of its own, because the first screen
 * shows it (the rail) and nothing else of the assistant. The stroke is the one of the icons around it.
 */
export function IconAssistant({ px = 20 }: { px?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M10.5 4.5h-4A2.5 2.5 0 0 0 4 7v8a2.5 2.5 0 0 0 2.5 2.5H8V21l4.2-3.5h5.3A2.5 2.5 0 0 0 20 15v-1.2" />
      <path
        d="M17.4 1.4c.73 3.54 1.66 4.47 5.2 5.2-3.54.73-4.47 1.66-5.2 5.2-.73-3.54-1.66-4.47-5.2-5.2 3.54-.73 4.47-1.66 5.2-5.2z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}
