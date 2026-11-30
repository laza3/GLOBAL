import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Lock, Plus, ShieldCheck, TriangleAlert, UserCog, Wand2 } from 'lucide-react';
import clsx from 'clsx';
import type { PermissionDef } from '@shared/permissions';
import { api } from '@/api/client';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, Select, Skeleton, Switch, Tabs } from '@/components/ui';
import { useToast } from '@/components/toast';
import { fmtDateTime, initials, relTime } from '@/lib/format';
import '@/styles/tables.css';

interface UserDto { id: number; username: string; displayName: string; phone: string | null; roleId: number; roleKey: string; roleName: string; isActive: boolean; mustChangePassword: boolean; lastLoginAt: number | null; onlineAt: number | null }
interface RoleDto { id: number; key: string; name: string; description: string; isSystem: boolean; permissions: string[]; userCount: number }

export default function EmployeesPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'comptes' | 'roles'>('comptes');
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}><div><h1>Employés</h1><p>Comptes, rôles et permissions. Les droits sont contrôlés par le serveur : masquer un bouton ne suffit jamais.</p></div></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'comptes', label: 'Comptes' }, ...(can('users.view', 'roles.manage') ? [{ value: 'roles' as const, label: 'Rôles et permissions' }] : [])]} />
      {tab === 'comptes' ? <Accounts /> : <Roles />}
    </div>
  );
}

const genPassword = () => {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const a = new Uint32Array(10);
  (globalThis.crypto ?? ({ getRandomValues: (x: Uint32Array) => x.map(() => Math.floor(Math.random() * 4e9)) } as Crypto)).getRandomValues(a);
  return [...a].map((n) => chars[n % chars.length]).join('') + '7';
};

function Accounts() {
  const { can, me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users', 'list'], queryFn: () => api.get<{ users: UserDto[] }>('/users') });
  const [edit, setEdit] = useState<UserDto | 'new' | null>(null);
  const [reset, setReset] = useState<UserDto | null>(null);
  const toggle = useMutation({ mutationFn: (u: UserDto) => api.patch(`/users/${u.id}`, { isActive: !u.isActive }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }), onError: (e) => toast.fail(e) });
  const canManage = can('users.manage');
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Comptes</div><div className="card-sub">Chaque opération est rattachée à son auteur. Un compte désactivé est déconnecté immédiatement.</div></div>{canManage && <Button variant="primary" size="sm" onClick={() => setEdit('new')}><Plus size={15} /> Nouveau compte</Button>}</div>
      <div className="card-body">
        {users.isLoading ? <Skeleton h={160} /> : users.data!.users.map((u) => (
          <div key={u.id} className="tx-row" style={{ opacity: u.isActive ? 1 : 0.5 }}>
            <div className="avatar brand" style={{ position: 'relative' }}>{initials(u.displayName)}{u.onlineAt && <i className="live-dot" style={{ position: 'absolute', right: -2, bottom: -2, width: 10, height: 10, border: '2px solid var(--surface)' }} />}</div>
            <div className="grow">
              <div className="row gap-8 wrap"><b>{u.displayName}</b><span className="faint" style={{ fontSize: 12 }}>@{u.username}</span>{u.id === me?.user.id && <Badge tone="brand">Vous</Badge>}{!u.isActive && <Badge tone="bad">Désactivé</Badge>}{u.mustChangePassword && <Badge tone="warn">Mot de passe temporaire</Badge>}</div>
              <div className="faint" style={{ fontSize: 12 }}>{u.roleName} · {u.onlineAt ? 'en ligne' : u.lastLoginAt ? `dernière connexion ${relTime(u.lastLoginAt)}` : 'jamais connecté'}</div>
            </div>
            {canManage && (
              <div className="row gap-8">
                <Button size="sm" variant="ghost" onClick={() => setEdit(u)}>Modifier</Button>
                <Button size="sm" variant="ghost" onClick={() => setReset(u)}><KeyRound size={14} /> Mot de passe</Button>
                {u.id !== me?.user.id && <Switch checked={u.isActive} onChange={() => toggle.mutate(u)} />}
              </div>
            )}
          </div>
        ))}
      </div>
      {edit && <UserModal user={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {reset && <ResetModal user={reset} onClose={() => setReset(null)} />}
    </div>
  );
}

function UserModal({ user, onClose }: { user: UserDto | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ roles: RoleDto[] }>('/roles') });
  const [f, setF] = useState({ username: user?.username ?? '', displayName: user?.displayName ?? '', phone: user?.phone ?? '', roleId: user?.roleId ?? 0 });
  const [pw, setPw] = useState(() => (user ? '' : genPassword()));
  useEffect(() => { if (!f.roleId && roles.data) setF((x) => ({ ...x, roleId: (roles.data.roles.find((r) => r.key === 'employee') ?? roles.data.roles[0])!.id })); }, [roles.data, f.roleId]);
  const save = useMutation({
    mutationFn: () => (user ? api.patch(`/users/${user.id}`, { displayName: f.displayName.trim(), roleId: f.roleId, phone: f.phone.trim() || null }) : api.post('/users', { username: f.username.trim().toLowerCase(), displayName: f.displayName.trim(), roleId: f.roleId, phone: f.phone.trim() || null, password: pw, mustChangePassword: true })),
    onSuccess: () => { toast.success(user ? 'Compte modifié' : 'Compte créé', user ? undefined : `Mot de passe temporaire : ${pw}`); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={user ? `Modifier ${user.displayName}` : 'Nouveau compte'} subtitle={user ? undefined : 'L’employé choisira son mot de passe à la première connexion.'}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.displayName.trim() || (!user && f.username.trim().length < 3) || !f.roleId} onClick={() => save.mutate()}>{user ? 'Enregistrer' : 'Créer le compte'}</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom affiché"><Input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} autoFocus /></Field>
        {!user && <Field label="Identifiant de connexion" hint="Lettres minuscules, chiffres, . _ -"><Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoCapitalize="none" spellCheck={false} /></Field>}
        <Field label="Rôle"><Select value={f.roleId} onChange={(e) => setF({ ...f, roleId: Number(e.target.value) })}>{(roles.data?.roles ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <Field label="Téléphone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" /></Field>
        {!user && <Field label="Mot de passe temporaire" hint="À communiquer à l’employé : il devra le changer à sa première connexion."><div className="row"><Input value={pw} onChange={(e) => setPw(e.target.value)} /><Button variant="outline" icon onClick={() => setPw(genPassword())} aria-label="Générer"><Wand2 size={16} /></Button></div></Field>}
      </div>
    </Modal>
  );
}

function ResetModal({ user, onClose }: { user: UserDto; onClose: () => void }) {
  const toast = useToast();
  const [pw, setPw] = useState(genPassword());
  const m = useMutation({ mutationFn: () => api.post(`/users/${user.id}/reset-password`, { password: pw }), onSuccess: () => { toast.success('Mot de passe réinitialisé', `Nouveau mot de passe temporaire : ${pw}`); onClose(); }, onError: (e) => toast.fail(e) });
  return (
    <Modal open onClose={onClose} size="narrow" title={`Réinitialiser — ${user.displayName}`} subtitle="Ses sessions ouvertes sont fermées ; il devra choisir un nouveau mot de passe."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={pw.length < 8} onClick={() => m.mutate()}>Réinitialiser</Button></>}>
      <Field label="Mot de passe temporaire"><div className="row"><Input value={pw} onChange={(e) => setPw(e.target.value)} /><Button variant="outline" icon onClick={() => setPw(genPassword())} aria-label="Générer"><Wand2 size={16} /></Button></div></Field>
    </Modal>
  );
}

/* ───────────── Rôles & permissions ───────────── */
function Roles() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ roles: RoleDto[] }>('/roles') });
  const perms = useQuery({ queryKey: ['roles', 'permissions'], queryFn: () => api.get<{ permissions: PermissionDef[] }>('/roles/permissions'), staleTime: 300_000 });
  const [sel, setSel] = useState<number | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [newRole, setNewRole] = useState(false);
  const role = roles.data?.roles.find((r) => r.id === sel) ?? null;
  const canEdit = can('roles.manage') && !!role && role.key !== 'admin';

  useEffect(() => { if (!sel && roles.data) setSel((roles.data.roles.find((r) => r.key === 'employee') ?? roles.data.roles[0])?.id ?? null); }, [roles.data, sel]);
  useEffect(() => { if (role) setDraft(new Set(role.permissions)); }, [role?.id, role?.permissions.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const g = new Map<string, PermissionDef[]>();
    for (const p of perms.data?.permissions ?? []) g.set(p.group, [...(g.get(p.group) ?? []), p]);
    return [...g.entries()];
  }, [perms.data]);
  const dirty = role ? [...draft].sort().join() !== [...role.permissions].sort().join() : false;
  const save = useMutation({
    mutationFn: () => api.patch(`/roles/${role!.id}`, { permissions: [...draft] }),
    onSuccess: () => { toast.success('Permissions enregistrées', 'Les employés de ce rôle sont reconnectés pour appliquer les nouveaux droits.'); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e),
  });
  const del = useMutation({ mutationFn: () => api.del(`/roles/${role!.id}`), onSuccess: () => { toast.success('Rôle supprimé'); setSel(null); void qc.invalidateQueries(); }, onError: (e) => toast.fail(e) });
  const toggle = (k: string) => setDraft((d) => { const n = new Set(d); n.has(k) ? n.delete(k) : n.add(k); return n; });

  if (roles.isLoading || perms.isLoading) return <Skeleton h={300} r={20} />;
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(220px, 280px) minmax(0, 1fr)', alignItems: 'start' }}>
      <div className="card card-pad col" style={{ gap: 8 }}>
        {roles.data!.roles.map((r) => (
          <button key={r.id} className={clsx('chip')} onClick={() => setSel(r.id)} style={{ height: 'auto', padding: '10px 14px', borderRadius: 14, justifyContent: 'space-between', borderColor: sel === r.id ? 'var(--brand-line)' : undefined, background: sel === r.id ? 'var(--brand-soft)' : undefined, color: 'var(--text)' }}>
            <span style={{ textAlign: 'left' }}><b>{r.name}</b><div className="faint" style={{ fontSize: 12, fontWeight: 500 }}>{r.userCount} compte(s){r.key === 'admin' ? ' · verrouillé' : ''}</div></span>
            {r.key === 'admin' && <Lock size={14} />}
          </button>
        ))}
        {can('roles.manage') && <Button variant="outline" onClick={() => setNewRole(true)}><Plus size={15} /> Nouveau rôle</Button>}
      </div>
      <div className="card">
        {!role ? <Empty icon={<UserCog size={24} />} title="Choisissez un rôle" /> : (
          <>
            <div className="card-head"><div><div className="card-title">{role.name}</div><div className="card-sub">{role.description || 'Rôle personnalisé'}</div></div>
              <div className="row gap-8">{canEdit && !role.isSystem && !['cashier', 'employee'].includes(role.key) && role.userCount === 0 && <Button size="sm" variant="ghost" style={{ color: 'var(--bad)' }} onClick={() => window.confirm(`Supprimer le rôle « ${role.name} » ?`) && del.mutate()}>Supprimer</Button>}{canEdit && <Button size="sm" variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Enregistrer</Button>}</div></div>
            <div className="card-body col" style={{ gap: 18 }}>
              {role.key === 'admin' && <Notice icon={<ShieldCheck size={18} />}>Le rôle Administrateur / Gérant possède toujours toutes les permissions et ne peut pas être modifié (il garantit qu’un responsable garde la main).</Notice>}
              {groups.map(([g, list]) => (
                <div key={g}>
                  <div className="eyebrow" style={{ marginBottom: 8 }}>{g}</div>
                  <div className="col" style={{ gap: 2 }}>
                    {list.map((p) => (
                      <label key={p.key} className="row" style={{ padding: '8px 4px', cursor: canEdit ? 'pointer' : 'default', borderBottom: '1px solid var(--line)', gap: 12 }}>
                        <span className="switch" style={{ width: 38, height: 22 }}><input type="checkbox" checked={draft.has(p.key)} disabled={!canEdit} onChange={() => toggle(p.key)} /><span className="track" /><span className="thumb" style={{ width: 14, height: 14, top: 3 }} /></span>
                        <span className="grow" style={{ fontSize: 14 }}>{p.label}</span>
                        {p.sensitive && <Badge tone="warn"><TriangleAlert size={11} /> sensible</Badge>}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {newRole && <NewRoleModal onClose={() => setNewRole(false)} onCreated={(id) => { setNewRole(false); setSel(id); }} />}
    </div>
  );
}

function NewRoleModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const m = useMutation({ mutationFn: () => api.post<{ id: number }>('/roles', { name: name.trim(), description: desc.trim(), permissions: ['dashboard.view', 'tables.view'] }), onSuccess: (r) => { toast.success('Rôle créé', 'Cochez maintenant ses permissions.'); void qc.invalidateQueries({ queryKey: ['roles'] }); onCreated(r.id); }, onError: (e) => toast.fail(e) });
  return (
    <Modal open onClose={onClose} size="narrow" title="Nouveau rôle" footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={!name.trim()} onClick={() => m.mutate()}>Créer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom du rôle"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Serveur, Responsable de salle…" autoFocus /></Field>
        <Field label="Description"><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

void fmtDateTime;
