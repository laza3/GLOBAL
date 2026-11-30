import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageUp, Plus, RotateCcw, Wrench } from 'lucide-react';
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
