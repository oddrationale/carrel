import type { ReactNode } from 'react';

export function Switch({
  checked,
  onChange,
  disabled,
  label,
  describedBy,
  id,
}: {
  checked: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  label: string;
  describedBy?: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
    >
      <i />
    </button>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  className = '',
}: {
  value: T;
  options: { value: T; label: ReactNode; count?: number }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const i = options.findIndex((x) => x.value === value);
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              const n = options[(i + 1) % options.length];
              onChange(n.value);
              (
                e.currentTarget.parentElement?.children[(i + 1) % options.length] as HTMLElement
              )?.focus();
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              const j = (i - 1 + options.length) % options.length;
              onChange(options[j].value);
              (e.currentTarget.parentElement?.children[j] as HTMLElement)?.focus();
            }
          }}
          tabIndex={value === o.value ? 0 : -1}
        >
          {o.label}
          {o.count ? <span className="n">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function ProgressBar({
  fraction,
  className = '',
  label,
}: {
  fraction: number;
  className?: string;
  label?: string;
}) {
  const p = Math.max(0, Math.min(1, fraction)) * 100;
  return (
    <span
      className={`bar ${className}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(p)}
      aria-label={label}
    >
      <span style={{ width: `${p}%` }} />
    </span>
  );
}

export function PageHeader({
  title,
  children,
  sub,
}: {
  title: ReactNode;
  children?: ReactNode;
  sub?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pb-2">
      <div className="min-w-0">
        <h1 className="text-display">{title}</h1>
        {sub && <p className="text-caption muted mt-1">{sub}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </header>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      {icon && (
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-tonal text-primary">
          {icon}
        </div>
      )}
      <p className="text-heading">{title}</p>
      {children && <div className="text-caption muted max-w-sm">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Spinner({
  className = '',
  label = 'Loading',
}: {
  className?: string;
  label?: string;
}) {
  return <span className={`spinner ${className}`} role="status" aria-label={label} />;
}

export function PageLoading() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-text-muted">
      <Spinner />
    </div>
  );
}
