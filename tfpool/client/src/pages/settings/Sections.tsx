import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, HardDriveDownload, ImageUp, Plus, RotateCcw, Wrench } from 'lucide-react';
import clsx from 'clsx';
import { api } from '@/api/client';
import type { PaymentMethod, Plan } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Field, Input, Modal, Notice, NumberInput, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { useToast } from '@/components/toast';
import { Ticket } from '@/components/Ticket';
import { BrandLogo } from '@/layout/Shell';
import { fmtAr } from '@/lib/format';
import { DAYS, SectionCard, useSaveSection, useSettings, type DayHours, type Settings } from './common';
import type { TicketData } from '@/lib/print';

/* ───────────── Établissement + horaires + logo ───────────── */
export function BusinessSection() {
  const { can } = useAuth();
  const s = useSettings();
  const saveB = useSaveSection('business');
  const saveH = useSaveSection('hours', "Horaires d'ouverture enregistrés");
  const [b, setB] = useState<Settings['business'] | null>(null);
  const [h, setH] = useState<DayHours[] | null>(null);
  useEffect(() => { if (s.data) { setB(s.data.settings.business); setH(s.data.settings.hours.days); } }, [s.data]);
  const canEdit = can('settings.manage');
  if (!b || !h) return <Skeleton h={300} r={20} />;
  return (
    <div className="col" style={{ gap: 16 }}>
      <SectionCard title="Informations de TF POOL" subtitle="Affichées sur les tickets et l’écran de connexion.">
        <div className="form-grid">
          <Field label="Nom de l’établissement"><Input value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} disabled={!canEdit} /></Field>
          <Field label="Slogan"><Input value={b.tagline} onChange={(e) => setB({ ...b, tagline: e.target.value })} disabled={!canEdit} /></Field>
          <Field label="Adresse" full><Input value={b.address} onChange={(e) => setB({ ...b, address: e.target.value })} disabled={!canEdit} placeholder="Quartier, ville" /></Field>
          <Field label="Téléphone"><Input value={b.phone} onChange={(e) => setB({ ...b, phone: e.target.value })} disabled={!canEdit} /></Field>
          <Field label="E-mail"><Input value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} disabled={!canEdit} /></Field>
          <Field label="Devise"><Input value={b.currency} disabled /></Field>
          <Field label="Début de la journée comptable" hint="Si la salle ferme après minuit, indiquez l’heure à partir de laquelle une nouvelle journée commence (ex. 05 h). Les ventes de la nuit restent sur la bonne journée.">
            <Select value={b.businessDayStartHour} onChange={(e) => setB({ ...b, businessDayStartHour: Number(e.target.value) })} disabled={!canEdit}>{Array.from({ length: 13 }, (_, i) => <option key={i} value={i}>{i === 0 ? '00 h (minuit)' : `${String(i).padStart(2, '0')} h 00`}</option>)}</Select>
          </Field>
        </div>
        {canEdit && <div style={{ marginTop: 16 }}><Button variant="primary" loading={saveB.isPending} disabled={!b.name.trim()} onClick={() => saveB.mutate(b)}>Enregistrer</Button></div>}
      </SectionCard>

      <SectionCard title="Horaires d’ouverture" subtitle="Informatif. Laissez vide si les horaires varient.">
        <div className="col" style={{ gap: 8 }}>
          {h.map((d, i) => (
            <div key={i} className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div style={{ width: 96, fontWeight: 600 }}>{DAYS[i]}</div>
              <Switch checked={!d.closed} onChange={(v) => setH(h.map((x, j) => (j === i ? { ...x, closed: !v } : x)))} label={<span className="muted" style={{ minWidth: 52 }}>{d.closed ? 'Fermé' : 'Ouvert'}</span>} disabled={!canEdit} />
              {!d.closed && <><div style={{ width: 130 }}><Input type="time" value={d.open} onChange={(e) => setH(h.map((x, j) => (j === i ? { ...x, open: e.target.value } : x)))} disabled={!canEdit} /></div><span className="muted">à</span><div style={{ width: 130 }}><Input type="time" value={d.close} onChange={(e) => setH(h.map((x, j) => (j === i ? { ...x, close: e.target.value } : x)))} disabled={!canEdit} /></div></>}
            </div>
          ))}
        </div>
        {canEdit && <div style={{ marginTop: 16 }}><Button variant="primary" loading={saveH.isPending} onClick={() => saveH.mutate({ days: h })}>Enregistrer les horaires</Button></div>}
      </SectionCard>
      {canEdit && <LogoCard />}
    </div>
  );
}

function LogoCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const s = useSettings();
  const upload = useMutation({
    mutationFn: (dataUrl: string) => api.put('/settings/appearance/logo', { dataUrl }),
    onSuccess: () => { toast.success('Logo mis à jour'); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Logo refusé'),
  });
  const reset = useMutation({ mutationFn: () => api.del('/settings/appearance/logo'), onSuccess: () => { toast.success('Logo officiel rétabli'); void qc.invalidateQueries(); }, onError: (e) => toast.fail(e) });
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 1_800_000) return toast.error('Image trop lourde', '1,8 Mo maximum.');
    const r = new FileReader();
    r.onload = () => upload.mutate(String(r.result));
    r.readAsDataURL(f);
  };
  return (
    <SectionCard title="Logo" subtitle="Le logo officiel TF POOL est utilisé par défaut. Il est affiché sans déformation (format carré recommandé).">
      <div className="row" style={{ gap: 18, flexWrap: 'wrap' }}>
        <BrandLogo size={88} className="" />
        <div className="col" style={{ gap: 8 }}>
          <div className="row gap-8"><Button variant="outline" onClick={() => input.current?.click()} loading={upload.isPending}><ImageUp size={16} /> Remplacer le logo</Button>{s.data?.settings.appearance.logoFile && <Button variant="ghost" onClick={() => reset.mutate()}><RotateCcw size={15} /> Rétablir le logo officiel</Button>}</div>
          <span className="faint" style={{ fontSize: 12 }}>PNG, JPEG ou WebP · 1,8 Mo maximum</span>
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </div>
    </SectionCard>
  );
}

/* ───────────── Tables (billards + tables clients) ───────────── */
interface CfgTable { id: number; name: string; isActive: boolean; maintenance?: boolean; maintenanceNote?: string | null; sessionsCount?: number; ordersCount?: number; seats?: number; defaultPlanId?: number | null }

export function TablesSection() {
  return (
    <div className="col" style={{ gap: 16 }}>
      <Notice icon={<Wrench size={18} />}>Le nombre et le nom des tables sont entièrement configurables. Une table utilisée n’est jamais supprimée : elle est retirée du plan (l’historique reste lisible).</Notice>
      <TableList kind="billiard" />
      <TableList kind="lounge" />
    </div>
  );
}

function TableList({ kind }: { kind: 'billiard' | 'lounge' }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const base = kind === 'billiard' ? '/tables' : '/lounge-tables';
  const q = useQuery({ queryKey: [kind === 'billiard' ? 'tables' : 'lounge', 'config'], queryFn: () => api.get<{ tables: CfgTable[] }>(`${base}/config`) });
  const plans = useQuery({ queryKey: ['tariffs', 'plans'], queryFn: () => api.get<{ plans: Plan[] }>('/tariffs/plans'), enabled: kind === 'billiard' });
  const [edit, setEdit] = useState<CfgTable | 'new' | null>(null);
  const canEdit = can('tables.manage');
  const refresh = () => void qc.invalidateQueries();
  const act = useMutation({
    mutationFn: (v: { path: string; body: object }) => api.post(`${base}${v.path}`, v.body),
    onSuccess: refresh,
    onError: (e) => toast.fail(e),
  });
  const title = kind === 'billiard' ? 'Tables de billard' : 'Tables clients (salon)';
  const sub = kind === 'billiard' ? 'Sessions chronométrées et facturées selon la grille tarifaire.' : 'Lieu de service des commandes : chaque table a une addition ouverte jusqu’au paiement.';
  const active = q.data?.tables.filter((t) => t.isActive) ?? [];
  return (
    <SectionCard title={`${title} — ${active.length}`} subtitle={sub} actions={canEdit && <Button size="sm" variant="primary" onClick={() => setEdit('new')}><Plus size={15} /> Ajouter</Button>}>
      {q.isLoading ? <Skeleton h={100} /> : (
        <div className="col" style={{ gap: 0 }}>
          {q.data!.tables.map((t) => (
            <div key={t.id} className="tx-row" style={{ opacity: t.isActive ? 1 : 0.5 }}>
              <div className="grow"><b>{t.name}</b><div className="faint" style={{ fontSize: 12 }}>{kind === 'lounge' ? `${t.seats} places` : t.defaultPlanId ? `Tarif : ${plans.data?.plans.find((p) => p.id === t.defaultPlanId)?.name ?? '…'}` : 'Tarif par défaut'}{(t.sessionsCount ?? t.ordersCount) ? ` · ${t.sessionsCount ?? t.ordersCount} ${kind === 'billiard' ? 'session(s)' : 'commande(s)'}` : ''}</div></div>
              {t.maintenance && <Badge tone="warn">Maintenance</Badge>}
              {!t.isActive && <Badge tone="bad">Retirée</Badge>}
              {canEdit && (
                <div className="row gap-8">
                  <Button size="sm" variant="ghost" onClick={() => setEdit(t)}>Modifier</Button>
                  {kind === 'billiard' && t.isActive && <Button size="sm" variant="ghost" onClick={() => act.mutate({ path: `/${t.id}/maintenance`, body: { maintenance: !t.maintenance, note: t.maintenance ? null : (window.prompt('Motif de la maintenance ?', 'Entretien') ?? null) } })}>{t.maintenance ? 'Remettre en service' : 'Maintenance'}</Button>}
                  <Button size="sm" variant="ghost" onClick={() => act.mutate({ path: `/${t.id}/active`, body: { active: !t.isActive } })}>{t.isActive ? 'Retirer' : 'Réactiver'}</Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {edit && <TableModal kind={kind} base={base} table={edit === 'new' ? null : edit} plans={plans.data?.plans ?? []} onClose={() => setEdit(null)} />}
    </SectionCard>
  );
}

function TableModal({ kind, base, table, plans, onClose }: { kind: 'billiard' | 'lounge'; base: string; table: CfgTable | null; plans: Plan[]; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(table?.name ?? '');
  const [seats, setSeats] = useState<number | null>(table?.seats ?? 4);
  const [planId, setPlanId] = useState<number | ''>(table?.defaultPlanId ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = kind === 'lounge' ? { name: name.trim(), seats: seats ?? 4 } : { name: name.trim(), defaultPlanId: planId || null };
      return table ? api.patch(`${base}/${table.id}`, body) : api.post(base, body);
    },
    onSuccess: () => { toast.success(table ? 'Table modifiée' : 'Table ajoutée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={table ? `Modifier ${table.name}` : kind === 'billiard' ? 'Nouvelle table de billard' : 'Nouvelle table client'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        {kind === 'lounge' ? <Field label="Nombre de places"><NumberInput value={seats} onChange={setSeats} min={1} max={40} /></Field> : (
          <Field label="Tarif de cette table" hint="Par défaut : tarif standard (ou tarif particulier en vigueur).">
            <Select value={planId} onChange={(e) => setPlanId(e.target.value ? Number(e.target.value) : '')}><option value="">Tarif par défaut</option>{plans.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/* ───────────── Caisse & moyens de paiement ───────────── */
export function CashSection() {
  const { can } = useAuth();
  const s = useSettings();
  const save = useSaveSection('cash');
  const [c, setC] = useState<Settings['cash'] | null>(null);
  useEffect(() => { if (s.data) setC(s.data.settings.cash); }, [s.data]);
  const canEdit = can('settings.manage');
  if (!c) return <Skeleton h={200} r={20} />;
  return (
    <div className="col" style={{ gap: 16 }}>
      <SectionCard title="Règles de caisse">
        <div className="col" style={{ gap: 16 }}>
          <Switch checked={c.requireOpenRegister} onChange={(v) => setC({ ...c, requireOpenRegister: v })} disabled={!canEdit} label={<span><b>Caisse ouverte obligatoire</b><div className="faint" style={{ fontSize: 12.5 }}>Aucun paiement sans poste de caisse ouvert (recommandé pour le suivi des écarts).</div></span>} />
          <Switch checked={c.allowPartialPayment} onChange={(v) => setC({ ...c, allowPartialPayment: v })} disabled={!canEdit} label={<span><b>Paiement partiel autorisé</b><div className="faint" style={{ fontSize: 12.5 }}>Permet d’encaisser en plusieurs fois ; le reste dû est suivi.</div></span>} />
          <div className="form-grid">
            <Field label="Fond de caisse proposé à l’ouverture"><NumberInput value={c.defaultFloat} onChange={(v) => setC({ ...c, defaultFloat: v ?? 0 })} suffix="Ar" disabled={!canEdit} /></Field>
            <Field label="Arrondi des remises en %" hint="Les remises en pourcentage sont arrondies à ce multiple."><NumberInput value={c.discountRounding} onChange={(v) => setC({ ...c, discountRounding: Math.max(1, v ?? 1) })} suffix="Ar" min={1} disabled={!canEdit} /></Field>
          </div>
          {canEdit && <div><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(c)}>Enregistrer</Button></div>}
        </div>
      </SectionCard>
      <MethodsCard />
    </div>
  );
}

function MethodsCard() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['payment-methods'], queryFn: () => api.get<{ methods: PaymentMethod[] }>('/payment-methods') });
  const [edit, setEdit] = useState<PaymentMethod | 'new' | null>(null);
  const toggle = useMutation({ mutationFn: (v: { id: number; isActive: boolean }) => api.patch(`/payment-methods/${v.id}`, { isActive: v.isActive }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['payment-methods'] }), onError: (e) => toast.fail(e) });
  const canEdit = can('settings.manage');
  return (
    <SectionCard title="Moyens de paiement" subtitle="Les « espèces » alimentent le solde théorique du tiroir ; les autres sont suivis par moyen." actions={canEdit && <Button size="sm" variant="primary" onClick={() => setEdit('new')}><Plus size={15} /> Ajouter</Button>}>
      {q.data?.methods.map((m) => (
        <div key={m.id} className="tx-row" style={{ opacity: m.isActive ? 1 : 0.5 }}>
          <div className="grow"><b>{m.name}</b><div className="faint" style={{ fontSize: 12 }}>{{ cash: 'Espèces (tiroir-caisse)', mobile: 'Mobile money', card: 'Carte', other: 'Autre' }[m.kind]}{m.requiresReference ? ' · référence obligatoire' : ''}</div></div>
          {canEdit && <><Button size="sm" variant="ghost" onClick={() => setEdit(m)}>Modifier</Button><Switch checked={m.isActive} onChange={(v) => toggle.mutate({ id: m.id, isActive: v })} /></>}
        </div>
      ))}
      {edit && <MethodModal m={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </SectionCard>
  );
}

function MethodModal({ m, onClose }: { m: PaymentMethod | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(m?.name ?? '');
  const [kind, setKind] = useState<PaymentMethod['kind']>(m?.kind ?? 'mobile');
  const [ref, setRef] = useState(m?.requiresReference ?? true);
  const save = useMutation({
    mutationFn: () => (m ? api.patch(`/payment-methods/${m.id}`, { name: name.trim(), kind, requiresReference: ref }) : api.post('/payment-methods', { name: name.trim(), kind, requiresReference: ref })),
    onSuccess: () => { toast.success('Moyen de paiement enregistré'); void qc.invalidateQueries({ queryKey: ['payment-methods'] }); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={m ? 'Modifier le moyen de paiement' : 'Nouveau moyen de paiement'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Carte bancaire" autoFocus /></Field>
        <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as PaymentMethod['kind'])} disabled={!!m}><option value="cash">Espèces (compté dans le tiroir)</option><option value="mobile">Mobile money</option><option value="card">Carte</option><option value="other">Autre</option></Select></Field>
        <Switch checked={ref} onChange={setRef} label="Référence de transaction obligatoire" />
      </div>
    </Modal>
  );
}

/* ───────────── Tickets ───────────── */
export function TicketSection() {
  const { can } = useAuth();
  const s = useSettings();
  const save = useSaveSection('ticket');
  const [t, setT] = useState<Settings['ticket'] | null>(null);
  useEffect(() => { if (s.data) setT(s.data.settings.ticket); }, [s.data]);
  if (!t || !s.data) return <Skeleton h={260} r={20} />;
  const canEdit = can('settings.manage');
  const b = s.data.settings.business;
  // Aperçu : exemple clairement fictif, uniquement pour visualiser la mise en page.
  const sample: TicketData = {
    business: b, ticket: t, logoFile: s.data.settings.appearance.logoFile, printedAt: Date.now(),
    invoice: { id: 0, number: 'EXEMPLE-0001', kind: 'session', status: 'paid', customerId: null, customerName: 'Exemple', tableId: 1, tableName: 'Billard 1', subtotal: 8000, discountTotal: 0, total: 8000, paidAmount: 8000, remaining: 0, issuedAt: Date.now(), closedAt: null, voidReason: null, note: null, sessionId: null, needsReview: false, pointsEarned: 0,
      lines: [{ id: 1, kind: 'billiard', stream: 'billiard', label: 'Billard — Billard 1 · 52 min', qty: 1, unitPrice: 8000, total: 8000, voided: false, voidReason: null, orderId: null, productId: null }],
      payments: [{ id: 1, invoiceId: 0, invoiceNumber: 'EXEMPLE-0001', kind: 'payment', amount: 8000, status: 'valid', method: 'Espèces', methodId: 1, methodKind: 'cash', tendered: 10000, changeGiven: 2000, reference: null, reason: null, refundOf: null, customerName: null, at: Date.now(), user: 'Caissier', userId: 0, voidedAt: null, voidedBy: null, voidReason: null, cashSessionId: null, businessDate: '' }] },
  };
  return (
    <div className="grid grid-2" style={{ alignItems: 'start' }}>
      <SectionCard title="Tickets de paiement" subtitle="Impression 58 mm ou 80 mm depuis le navigateur.">
        <div className="col" style={{ gap: 14 }}>
          <Field label="Largeur du papier"><Select value={t.paperWidth} onChange={(e) => setT({ ...t, paperWidth: Number(e.target.value) as 58 | 80 })} disabled={!canEdit}><option value={80}>80 mm</option><option value={58}>58 mm</option></Select></Field>
          <Field label="Texte d’en-tête"><Textarea value={t.header} onChange={(e) => setT({ ...t, header: e.target.value })} disabled={!canEdit} rows={2} /></Field>
          <Field label="Texte de pied de page"><Textarea value={t.footer} onChange={(e) => setT({ ...t, footer: e.target.value })} disabled={!canEdit} rows={2} /></Field>
          <Switch checked={t.showLogo} onChange={(v) => setT({ ...t, showLogo: v })} label="Afficher le logo" disabled={!canEdit} />
          <Switch checked={t.showPhone} onChange={(v) => setT({ ...t, showPhone: v })} label="Afficher le téléphone" disabled={!canEdit} />
          <Switch checked={t.showStaff} onChange={(v) => setT({ ...t, showStaff: v })} label="Afficher l’employé qui a encaissé" disabled={!canEdit} />
          {canEdit && <div><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(t)}>Enregistrer</Button></div>}
        </div>
      </SectionCard>
      <SectionCard title="Aperçu" subtitle="Exemple fictif pour visualiser la mise en page.">
        <div className={clsx('ticket-preview', `w${t.paperWidth}`)}><PreviewTicket d={sample} /></div>
      </SectionCard>
    </div>
  );
}

function PreviewTicket({ d }: { d: TicketData }) {
  // Le composant Ticket est stylé pour l'impression ; ici on l'affiche à l'écran dans un cadre « papier ».
  return <div className="paper"><Ticket d={d} preview /></div>;
}

void fmtAr;

/* ───────────── Fidélité ───────────── */
interface Reward { id: number; name: string; description: string | null; pointsCost: number; discountKind: 'fixed' | 'percent'; value: number; isActive: boolean }

export function LoyaltySection() {
  const { can } = useAuth();
  const s = useSettings();
  const save = useSaveSection('loyalty', 'Programme de fidélité enregistré');
  const [l, setL] = useState<Settings['loyalty'] | null>(null);
  const [edit, setEdit] = useState<Reward | 'new' | null>(null);
  const rewards = useQuery({ queryKey: ['loyalty', 'rewards'], queryFn: () => api.get<{ rewards: Reward[] }>('/loyalty/rewards') });
  useEffect(() => { if (s.data) setL(s.data.settings.loyalty); }, [s.data]);
  if (!l) return <Skeleton h={240} r={20} />;
  return (
    <div className="col" style={{ gap: 16 }}>
      <SectionCard title="Programme de fidélité" subtitle="Les points sont gagnés quand une facture rattachée à un client est entièrement payée, et retirés si un paiement est annulé ou remboursé.">
        <div className="col" style={{ gap: 16 }}>
          <Switch checked={l.enabled} onChange={(v) => setL({ ...l, enabled: v })} disabled={!can('settings.manage')} label={<span><b>Activer la fidélité</b><div className="faint" style={{ fontSize: 12.5 }}>Désactivée par défaut : aucune règle n’est inventée, choisissez la vôtre.</div></span>} />
          <Field label="1 point gagné par tranche de" hint="Ex. 1 000 Ar : une facture soldée de 8 000 Ar rapporte 8 points."><NumberInput value={l.spendPerPoint} onChange={(v) => setL({ ...l, spendPerPoint: Math.max(1, v ?? 1) })} suffix="Ar" min={1} disabled={!can('settings.manage')} /></Field>
          {can('settings.manage') && <div><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(l)}>Enregistrer</Button></div>}
        </div>
      </SectionCard>
      <SectionCard title="Récompenses" subtitle="Avantages que les clients peuvent obtenir en échange de points (appliqués comme remise à l’encaissement)." actions={can('loyalty.manage') && <Button size="sm" variant="primary" onClick={() => setEdit('new')}><Plus size={15} /> Récompense</Button>}>
        {!rewards.data?.rewards.length ? <div className="muted">Aucune récompense définie.</div> : rewards.data.rewards.map((r) => (
          <div key={r.id} className="tx-row" style={{ opacity: r.isActive ? 1 : 0.5 }}>
            <div className="grow"><b>{r.name}</b><div className="faint" style={{ fontSize: 12 }}>{r.pointsCost} points → remise de {r.discountKind === 'percent' ? `${r.value} %` : fmtAr(r.value)}{r.description ? ` · ${r.description}` : ''}</div></div>
            {can('loyalty.manage') && <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>Modifier</Button>}
          </div>
        ))}
      </SectionCard>
      {edit && <RewardModal r={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function RewardModal({ r, onClose }: { r: Reward | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: r?.name ?? '', description: r?.description ?? '', pointsCost: r?.pointsCost ?? (null as number | null), discountKind: r?.discountKind ?? ('fixed' as 'fixed' | 'percent'), value: r?.value ?? (null as number | null), isActive: r?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name.trim(), description: f.description.trim() || null, pointsCost: f.pointsCost, discountKind: f.discountKind, value: f.value, isActive: f.isActive };
      return r ? api.put(`/loyalty/rewards/${r.id}`, body) : api.post('/loyalty/rewards', body);
    },
    onSuccess: () => { toast.success('Récompense enregistrée'); void qc.invalidateQueries({ queryKey: ['loyalty'] }); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={r ? 'Modifier la récompense' : 'Nouvelle récompense'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.name.trim() || !f.pointsCost || !f.value} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ex. 30 minutes offertes" autoFocus /></Field>
        <div className="form-grid">
          <Field label="Coût en points"><NumberInput value={f.pointsCost} onChange={(v) => setF({ ...f, pointsCost: v })} min={1} /></Field>
          <Field label="Type de remise"><Select value={f.discountKind} onChange={(e) => setF({ ...f, discountKind: e.target.value as 'fixed' | 'percent' })}><option value="fixed">Montant fixe</option><option value="percent">Pourcentage</option></Select></Field>
          <Field label="Valeur de la remise"><NumberInput value={f.value} onChange={(v) => setF({ ...f, value: v })} suffix={f.discountKind === 'percent' ? '%' : 'Ar'} max={f.discountKind === 'percent' ? 100 : undefined} /></Field>
        </div>
        <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        {r && <Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Récompense active" />}
      </div>
    </Modal>
  );
}

/* ───────────── Commandes & réservations ───────────── */
export function OperationsSection() {
  const { can } = useAuth();
  const s = useSettings();
  const saveO = useSaveSection('orders');
  const saveR = useSaveSection('reservations');
  const [o, setO] = useState<Settings['orders'] | null>(null);
  const [r, setR] = useState<Settings['reservations'] | null>(null);
  useEffect(() => { if (s.data) { setO(s.data.settings.orders); setR(s.data.settings.reservations); } }, [s.data]);
  if (!o || !r) return <Skeleton h={240} r={20} />;
  const ed = can('settings.manage');
  return (
    <div className="col" style={{ gap: 16 }}>
      <SectionCard title="Commandes et stock">
        <div className="col" style={{ gap: 16 }}>
          <Switch checked={o.blockOutOfStock} onChange={(v) => setO({ ...o, blockOutOfStock: v })} disabled={!ed} label={<span><b>Refuser la vente d’un produit épuisé</b><div className="faint" style={{ fontSize: 12.5 }}>Désactivez si votre stock n’est pas encore tenu à jour : la vente passe et le solde peut devenir négatif (visible dans les alertes).</div></span>} />
          <div className="faint" style={{ fontSize: 13 }}>Le stock est décrémenté à la création de la commande et restitué à l’identique en cas d’annulation.</div>
          {ed && <div><Button variant="primary" loading={saveO.isPending} onClick={() => saveO.mutate(o)}>Enregistrer</Button></div>}
        </div>
      </SectionCard>
      <SectionCard title="Réservations">
        <div className="form-grid">
          <Field label="Table affichée « Réservée » avant l’heure" hint="La table se bloque pour les clients de passage X minutes avant le début."><NumberInput value={r.holdMinutes} onChange={(v) => setR({ ...r, holdMinutes: v ?? 0 })} suffix="min" max={240} disabled={!ed} /></Field>
          <Field label="Durée proposée par défaut"><NumberInput value={r.defaultDurationMin} onChange={(v) => setR({ ...r, defaultDurationMin: Math.max(15, v ?? 15) })} suffix="min" min={15} max={720} disabled={!ed} /></Field>
        </div>
        {ed && <div style={{ marginTop: 16 }}><Button variant="primary" loading={saveR.isPending} onClick={() => saveR.mutate(r)}>Enregistrer</Button></div>}
      </SectionCard>
    </div>
  );
}

/* ───────────── Sauvegardes ───────────── */
interface BackupInfo { status: { at: number; ok: boolean; file: string | null; message: string; extraOk: boolean | null } | null; settings: Settings['backup']; directory: string; dbFile: string; files: { name: string; size: number; at: number }[]; totalSize: number }

export function BackupSection() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['backup', 'info'], queryFn: () => api.get<BackupInfo>('/backups'), refetchInterval: 60_000 });
  const save = useSaveSection('backup', 'Paramètres de sauvegarde enregistrés');
  const [b, setB] = useState<Settings['backup'] | null>(null);
  useEffect(() => { if (q.data) setB(q.data.settings); }, [q.data]);
  const run = useMutation({
    mutationFn: () => api.post<{ status: { ok: boolean; message: string } }>('/backups/run'),
    onSuccess: (r) => { r.status.ok ? toast.success('Sauvegarde réussie', r.status.message) : toast.error('Sauvegarde incomplète', r.status.message); void qc.invalidateQueries({ queryKey: ['backup'] }); },
    onError: (e) => toast.fail(e, 'Sauvegarde impossible'),
  });
  if (!q.data || !b) return <Skeleton h={300} r={20} />;
  const st = q.data.status;
  const mb = (n: number) => `${(n / 1_048_576).toFixed(n > 10_485_760 ? 0 : 1)} Mo`;
  return (
    <div className="col" style={{ gap: 16 }}>
      <Notice tone={st ? (st.ok ? 'ok' : 'bad') : 'warn'} icon={<Database size={18} />}>
        {st ? <><b>{st.ok ? 'Dernière sauvegarde réussie' : 'Dernière sauvegarde en ÉCHEC'}</b> — {new Date(st.at + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')} · {st.message}</> : <><b>Aucune sauvegarde pour l’instant.</b> La première sera créée automatiquement peu après le démarrage du serveur.</>}
      </Notice>
      <SectionCard title="Sauvegarde automatique" subtitle="Copie cohérente à chaud de la base (sans interrompre le travail), vérifiée à chaque fois, avec rotation des anciennes copies. Une copie de sécurité est aussi faite à l’arrêt du serveur."
        actions={<Button variant="primary" size="sm" loading={run.isPending} onClick={() => run.mutate()}><HardDriveDownload size={15} /> Sauvegarder maintenant</Button>}>
        <div className="col" style={{ gap: 16 }}>
          <Switch checked={b.enabled} onChange={(v) => setB({ ...b, enabled: v })} label={<b>Sauvegardes automatiques activées</b>} />
          <div className="form-grid">
            <Field label="Fréquence : toutes les"><NumberInput value={b.everyHours} onChange={(v) => setB({ ...b, everyHours: Math.min(168, Math.max(1, v ?? 6)) })} suffix="heures" min={1} max={168} /></Field>
            <Field label="Copies conservées" hint="Les plus anciennes sont supprimées (jamais moins de 3)."><NumberInput value={b.keep} onChange={(v) => setB({ ...b, keep: Math.min(365, Math.max(3, v ?? 30)) })} min={3} max={365} /></Field>
            <Field label="Copie supplémentaire (recommandé)" hint="Dossier absolu sur un AUTRE disque, une clé USB ou un dossier synchronisé (ex. D:\Sauvegardes TF POOL). Protège contre la panne du PC." full><Input value={b.extraDirectory} onChange={(e) => setB({ ...b, extraDirectory: e.target.value })} placeholder="D:\Sauvegardes TF POOL" /></Field>
          </div>
          <div><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(b)}>Enregistrer</Button></div>
        </div>
      </SectionCard>
      <SectionCard title={`Copies disponibles — ${q.data.files.length}`} subtitle={`${q.data.directory} · ${mb(q.data.totalSize)}`}>
        {!q.data.files.length ? <div className="muted">Aucune copie.</div> : q.data.files.slice(0, 12).map((f) => (
          <div key={f.name} className="tx-row">
            <div className="grow"><b className="ellipsis">{f.name}</b><div className="faint" style={{ fontSize: 12 }}>{new Date(f.at + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')} · {mb(f.size)}</div></div>
            <a className="btn btn-sm btn-ghost" href={`/api/backups/${f.name}/download`}>Télécharger</a>
          </div>
        ))}
      </SectionCard>
      <SectionCard title="Restaurer une sauvegarde" subtitle="Volontairement hors de l’interface : une restauration remplace toute la base et ne doit se faire que serveur arrêté.">
        <ol className="muted" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 6, fontSize: 14 }}>
          <li>Arrêtez le serveur TF POOL.</li>
          <li>Dans le dossier du logiciel, lancez : <code>npm run restore -- {q.data.files[0]?.name ?? 'nom-de-la-sauvegarde.db'}</code> (vérification d’intégrité, rien n’est détruit : l’ancienne base est conservée à côté).</li>
          <li>Relancez la commande avec <code>--yes</code> pour confirmer, puis redémarrez le serveur.</li>
        </ol>
      </SectionCard>
    </div>
  );
}
