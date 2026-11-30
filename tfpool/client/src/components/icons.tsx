import type { SVGProps } from 'react';

/** Icônes billard au même style que lucide (trait 1.75, extrémités arrondies). */
const base = (p: SVGProps<SVGSVGElement> & { size?: number }) => {
  const { size = 24, ...rest } = p;
  return { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, ...rest };
};

export function PoolTableIcon(p: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg {...base(p)}>
      <rect x="2.5" y="5.5" width="19" height="13" rx="3.2" />
      <rect x="5.6" y="8.6" width="12.8" height="6.8" rx="1.2" />
      <circle cx="9" cy="12" r="1.15" />
      <circle cx="14.2" cy="11" r="1.15" />
      <circle cx="15.6" cy="13.2" r="1.15" />
    </svg>
  );
}

export function Ball8Icon(p: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg {...base(p)}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3.6" />
      <path d="M12 10.3a.9.9 0 1 0 0 1.4M12 11.7a1 1 0 1 1 0 1.9 1 1 0 0 1 0-1.9" strokeWidth="1.2" />
    </svg>
  );
}

export function CueIcon(p: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg {...base(p)}>
      <path d="M3 21 17.5 6.5" />
      <path d="m16 5 3-3 3 3-3 3z" />
      <circle cx="6.2" cy="17.8" r=".6" />
    </svg>
  );
}
