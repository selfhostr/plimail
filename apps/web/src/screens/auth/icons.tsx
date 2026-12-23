// Icons of the sign-in pages, drawn like the mockups' small icons (24 grid, 1.8 stroke, round caps).
import type { SVGProps } from 'react';

function Small({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconAlert(props: SVGProps<SVGSVGElement>) {
  return (
    <Small {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5" />
      <path d="M12 16.5h.01" />
    </Small>
  );
}

export function IconKey(props: SVGProps<SVGSVGElement>) {
  return (
    <Small {...props}>
      <circle cx="8" cy="15" r="4" />
      <path d="m10.8 12.2 8.7-8.7" />
      <path d="m16 7 3 3" />
      <path d="m18.5 4.5 2 2" />
    </Small>
  );
}

export function IconLock(props: SVGProps<SVGSVGElement>) {
  return (
    <Small {...props}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </Small>
  );
}

export function IconEye({ crossed, ...props }: SVGProps<SVGSVGElement> & { crossed: boolean }) {
  return (
    <Small width={20} height={20} {...props}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
      {crossed ? <path d="M4 20 20 4" /> : null}
    </Small>
  );
}

export function IconPhone(props: SVGProps<SVGSVGElement>) {
  return (
    <Small {...props}>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </Small>
  );
}
