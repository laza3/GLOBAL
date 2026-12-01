import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import clsx from 'clsx';

/* ───────── Bouton ───────── */
type Variant = 'default' | 'primary' | 'ghost' | 'outline' | 'danger' | 'ok' | 'warn';
type Size = 'sm' | 'md' | 'lg' | 'xl';
export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  block?: boolean;
  icon?: boolean;
  loading?: boolean;
}
export function Button({ variant = 'default', size = 'md', block, icon, loading, className, children, disabled, type = 'button', ...rest }: BtnProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={clsx('btn', variant !== 'default' && `btn-${variant}`, size !== 'md' && `btn-${size}`, block && 'btn-block', icon && 'btn-icon', className)}
      {...rest}
    >
      {loading ? <span className="spinner" /> : null}
      {children}
    </button>
  );
}

/* ───────── Champs ───────── */
export function Field({ label, hint, error, children, className, full }: { label?: string; hint?: string; error?: string | null; children: ReactNode; className?: string; full?: boolean }) {
  const id = useId();
  return (
    <div className={clsx('field', full && 'full', className)}>
      {label && <label htmlFor={id}>{label}</label>}
      <FieldCtx.Provider value={id}>{children}</FieldCtx.Provider>
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}
import { createContext, useContext } from 'react';
const FieldCtx = createContext<string | undefined>(undefined);

export function Input({ invalid, className, ...p }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const id = useContext(FieldCtx);
  return <input id={id} className={clsx('input', invalid && 'invalid', className)} {...p} />;
}
export function Select({ invalid, className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  const id = useContext(FieldCtx);
  return (
    <select id={id} className={clsx('select', invalid && 'invalid', className)} {...p}>
      {children}
    </select>
  );
}
export function Textarea({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useContext(FieldCtx);
  return <textarea id={id} className={clsx('textarea', className)} {...p} />;
}

/** Champ numérique entier (Ariary, minutes…) : accepte la saisie vide, ne laisse passer que des chiffres. */
export function NumberInput({ value, onChange, min = 0, max, suffix, className, ...p }: { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; suffix?: string; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max'>) {
  const id = useContext(FieldCtx);
  const el = (
    <input
      id={id}
      inputMode="numeric"
      className={clsx('input', 'num', className)}
      value={value == null ? '' : String(value)}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d]/g, '');
        if (raw === '') return onChange(null);
        let n = Number(raw);
        if (max !== undefined) n = Math.min(n, max);
        onChange(Math.max(min, n));
      }}
      {...p}
    />
  );
  return suffix ? (
    <div className="input-suffix">
      {el}
      <span className="suffix">{suffix}</span>
    </div>
  ) : (
    el
  );
}

/** Nombre à virgule (0,125 — la virgule ou le point sont acceptés). Contrairement à NumberInput, accepte les décimales. */
export function DecimalInput({ value, onChange, min = 0, max, suffix, className, ...p }: { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; suffix?: string; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max'>) {
  const id = useContext(FieldCtx);
  const parse = (s: string): number | null => {
    const t = s.replace(',', '.');
    if (t === '' || t === '.') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };
  const show = (v: number | null) => (v == null ? '' : String(v).replace('.', ','));
  const [text, setText] = useState(show(value));
  useEffect(() => { if (parse(text) !== value) setText(show(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const el = (
    <input
      id={id}
      inputMode="decimal"
      className={clsx('input', 'num', className)}
      value={text}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d.,]/g, '').replace(/([.,]).*?[.,]/g, '$1'); // un seul séparateur
        setText(raw);
        let n = parse(raw);
        if (n != null) { if (max !== undefined) n = Math.min(n, max); n = Math.max(min, n); }
        onChange(n);
      }}
      {...p}
    />
  );
  return suffix ? (<div className="input-suffix">{el}<span className="suffix">{suffix}</span></div>) : el;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className="check">
      <span className="switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="track" />
        <span className="thumb" />
      </span>
      {label}
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, block }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; block?: boolean }) {
  return (
    <div className={clsx('segmented', block && 'block')} role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value} className={clsx(value === o.value && 'active')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const Badge = ({ tone, children, dot, className }: { tone?: 'ok' | 'warn' | 'bad' | 'info' | 'brand' | 'outline'; children: ReactNode; dot?: boolean; className?: string }) => (
  <span className={clsx('badge', tone && `badge-${tone}`, className)}>
    {dot && <i className="dot" />}
    {children}
  </span>
);

export const Spinner = () => <span className="spinner" aria-label="Chargement" />;

export function Skeleton({ h = 16, w = '100%', r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skeleton" style={{ height: h, width: w, borderRadius: r }} />;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="ico">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Notice({ tone = 'info', icon, children }: { tone?: 'info' | 'warn' | 'bad' | 'ok' | 'brand'; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className={clsx('notice', tone !== 'info' && tone)}>
      {icon}
      <div>{children}</div>
    </div>
  );
}

/* ───────── Modal ───────── */
export function Modal({ open, onClose, title, subtitle, children, footer, size, dismissible = true }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'narrow' | 'wide'; dismissible?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissible) onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>('[autofocus], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)');
      (el ?? ref.current)?.focus();
    }, 30);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [open, onClose, dismissible]);
  if (!open) return null;
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && dismissible && onClose()}>
      <div className={clsx('modal', size)} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} ref={ref} tabIndex={-1}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{title}</div>
            {subtitle && <div className="modal-sub">{subtitle}</div>}
          </div>
          {dismissible && (
            <Button variant="ghost" size="sm" icon onClick={onClose} aria-label="Fermer">
              <X size={18} />
            </Button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirmer', danger, loading, onConfirm, onClose }: { open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; loading?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="narrow"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="muted">{message}</div>
    </Modal>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ReactNode; count?: number }[] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} className={clsx('tab', value === t.value && 'active')} onClick={() => onChange(t.value)}>
          {t.label}
          {t.count ? <span className="badge" style={{ marginLeft: 8, height: 20, padding: '0 7px' }}>{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
