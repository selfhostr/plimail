// The icons that stand for the labels of the event form (NouvelEvenement mockup): decorative, the fields are named.
import type { ReactNode } from 'react';

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const WhenIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Svg>
);
export const RepeatIcon = () => (
  <Svg>
    <path d="M5 11V9.5A3.5 3.5 0 0 1 8.500 6H19M16 3l3 3-3 3M19 13v1.5a3.5 3.5 0 0 1-3.500 3.500H5M8 21l-3-3 3-3" />
  </Svg>
);
export const BellIcon = () => (
  <Svg>
    <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4" />
  </Svg>
);
export const PlaceIcon = () => (
  <Svg>
    <path d="M12 21s-6.5-5.700-6.500-11a6.500 6.500 0 0 1 13 0c0 5.3-6.500 11-6.500 11z" />
    <circle cx="12" cy="10" r="2.3" />
  </Svg>
);
export const GuestsIcon = () => (
  <Svg>
    <circle cx="9" cy="8.5" r="3.5" />
    <path d="M3 19c.5-3.5 3-5 6-5s5.5 1.500 6 5M16 5.5a3.2 3.2 0 0 1 0 6M18 14.5c1.8.6 2.8 2 3 4.5" />
  </Svg>
);
export const TextIcon = () => (
  <Svg>
    <path d="M4 6.5h16M4 12h16M4 17.5h10" />
  </Svg>
);
export const CalendarIcon = () => (
  <Svg>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </Svg>
);
