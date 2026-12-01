import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { Button, Field, Input, Notice, Spinner } from '@/components/ui';
import { useToast } from '@/components/toast';
import { useAuth } from '@/auth/AuthContext';

export interface PublicInfo {
  name: string;
  tagline: string;
  needsSetup: boolean;
  version?: string;
}

function AuthFrame({ title, subtitle, children, hero }: { title: string; subtitle: string; children: ReactNode; hero?: { title: string; text: string } }) {
  return (
    <div className="auth-page">
      <div className="auth-wrap glass">
        <div className="auth-hero">
          {/* Logo officiel : affiché en entier, proportions d'origine (carré), jamais rogné ni déformé. */}
          <img className="auth-logo" src="/brand/logo.jpg" alt="TF POOL" width={360} height={360} />
          <div className="hero-text">
            <h2>{hero?.title ?? 'TF POOL'}</h2>
            <p>{hero?.text ?? 'Gestion de la salle : tables, caisse, commandes, stock et finances — au même endroit.'}</p>
          </div>
        </div>
        <div className="auth-form">
          <div>
            <h1>{title}</h1>
            <p className="sub">{subtitle}</p>
          </div>
          {children}
          <div className="auth-foot">Logiciel de gestion interne · accès réservé au personnel de TF POOL</div>
        </div>
      </div>
    </div>
  );
}

function PasswordInput({ value, onChange, autoComplete, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; autoComplete: string; placeholder?: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <Input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} placeholder={placeholder} autoFocus={autoFocus} style={{ paddingRight: 46 }} />
      <button type="button" className="pw-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} tabIndex={-1}>
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

export function LoginPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem('tfpool.lastUser') ?? '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post('/auth/login', { username: username.trim(), password });
      try {
        localStorage.setItem('tfpool.lastUser', username.trim());
      } catch {
        /* ignore */
      }
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Connexion impossible.');
      if (err instanceof ApiError && err.isNetwork) toast.error('Serveur injoignable', 'Vérifiez que le PC principal est allumé et connecté au réseau.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Connexion" subtitle="Identifiez-vous pour accéder à la gestion de TF POOL.">
      <form onSubmit={submit} className="col" style={{ gap: 16 }} noValidate>
        <Field label="Identifiant">
          <div className="input-with-icon">
            <User size={18} />
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus={!username} placeholder="ex. gerant" />
          </div>
        </Field>
        <Field label="Mot de passe">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" autoFocus={!!username} />
        </Field>
        {error && (
          <Notice tone="bad" icon={<Lock size={16} />}>
            {error}
          </Notice>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!username.trim() || !password}>
          Se connecter
        </Button>
      </form>
    </AuthFrame>
  );
}

export function SetupPage() {
  const qc = useQueryClient();
  const [form, setForm] = useState({ displayName: '', username: '', password: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const mismatch = form.confirm.length > 0 && form.confirm !== form.password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (form.password !== form.confirm) return setError('Les deux mots de passe ne correspondent pas.');
    setError(null);
    setBusy(true);
    try {
      await api.post('/auth/setup', { username: form.username.trim().toLowerCase(), displayName: form.displayName.trim(), password: form.password });
      await qc.invalidateQueries({ queryKey: ['public-info'] });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Création impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Bienvenue sur TF POOL" subtitle="Premier lancement : créez le compte du gérant. Il aura l’accès complet." hero={{ title: 'Installation', text: 'Ce compte est le seul créé par défaut. Aucun mot de passe n’est préinstallé.' }}>
      <form onSubmit={submit} className="col" style={{ gap: 14 }} noValidate>
        <Field label="Nom affiché">
          <Input value={form.displayName} onChange={(e) => set('displayName')(e.target.value)} placeholder="ex. Fanja R." autoFocus />
        </Field>
        <Field label="Identifiant de connexion" hint="3 à 30 caractères : lettres minuscules, chiffres, . _ -">
          <Input value={form.username} onChange={(e) => set('username')(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="ex. gerant" autoComplete="username" />
        </Field>
        <Field label="Mot de passe" hint="8 caractères minimum.">
          <PasswordInput value={form.password} onChange={set('password')} autoComplete="new-password" />
        </Field>
        <Field label="Confirmer le mot de passe" error={mismatch ? 'Les mots de passe ne correspondent pas.' : null}>
          <PasswordInput value={form.confirm} onChange={set('confirm')} autoComplete="new-password" />
        </Field>
        {error && (
          <Notice tone="bad" icon={<Lock size={16} />}>
            {error}
          </Notice>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!form.displayName.trim() || form.username.trim().length < 3 || form.password.length < 8 || mismatch || !form.confirm}>
          <ShieldCheck size={18} /> Créer le compte gérant
        </Button>
      </form>
    </AuthFrame>
  );
}

export function ChangePasswordPage() {
  const { me, logout } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [conf, setConf] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== conf) return setError('Les deux mots de passe ne correspondent pas.');
    setError(null);
    setBusy(true);
    try {
      await api.post('/auth/change-password', { currentPassword: cur, newPassword: next });
      toast.success('Mot de passe mis à jour');
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Échec.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Choisissez un nouveau mot de passe" subtitle={`Bonjour ${me?.user.displayName ?? ''}, votre mot de passe temporaire doit être remplacé avant de continuer.`} hero={{ title: 'Sécurité', text: 'Seul vous connaissez votre mot de passe personnel.' }}>
      <form onSubmit={submit} className="col" style={{ gap: 14 }} noValidate>
        <Field label="Mot de passe actuel (temporaire)">
          <PasswordInput value={cur} onChange={setCur} autoComplete="current-password" autoFocus />
        </Field>
        <Field label="Nouveau mot de passe" hint="8 caractères minimum.">
          <PasswordInput value={next} onChange={setNext} autoComplete="new-password" />
        </Field>
        <Field label="Confirmer">
          <PasswordInput value={conf} onChange={setConf} autoComplete="new-password" />
        </Field>
        {error && <Notice tone="bad" icon={<Lock size={16} />}>{error}</Notice>}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!cur || next.length < 8 || !conf}>
          <KeyRound size={18} /> Enregistrer
        </Button>
        <Button variant="ghost" block onClick={() => void logout()}>
          Se déconnecter
        </Button>
      </form>
    </AuthFrame>
  );
}

export function FullScreenLoader({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  return (
    <div className="auth-page">
      <div className="col" style={{ alignItems: 'center', gap: 18, textAlign: 'center' }}>
        <img src="/brand/logo.jpg" alt="TF POOL" width={96} height={96} style={{ borderRadius: 24, boxShadow: '0 20px 50px -16px rgba(0,0,0,.7)' }} />
        {error ? (
          <>
            <Notice tone="warn">{error}</Notice>
            {onRetry && <Button variant="primary" onClick={onRetry}>Réessayer</Button>}
          </>
        ) : (
          <Spinner />
        )}
      </div>
    </div>
  );
}

export function usePublicInfo() {
  return useQuery({ queryKey: ['public-info'], queryFn: () => api.get<PublicInfo>('/auth/public-info'), retry: 1, staleTime: 60_000 });
}
