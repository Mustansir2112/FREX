import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost';
  children: ReactNode;
};

/**
 * Spreads {...rest}, so a data-frex-id passed in as a prop REACHES the DOM.
 * Clicking this in the picker selects the <Button> usage site directly.
 */
export function Button({ variant = 'primary', children, ...rest }: Props) {
  const base = 'px-3 py-1.5 rounded text-sm font-medium';
  const look =
    variant === 'primary'
      ? 'bg-blue-600 text-white hover:bg-blue-700'
      : 'bg-transparent text-gray-500 hover:text-gray-800';

  return (
    <button className={`${base} ${look}`} {...rest}>
      {children}
    </button>
  );
}

/**
 * Deliberately does NOT spread props, so a data-frex-id passed in is DROPPED.
 * Clicking this falls back to the nearest annotated ancestor — which is still
 * inside the correct file. This is the documented fallback path, LLD §3.2.
 */
export function Badge({ children }: { children: ReactNode }) {
  return <span className="ml-2 rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-400">{children}</span>;
}
