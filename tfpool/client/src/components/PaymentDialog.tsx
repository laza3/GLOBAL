import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Banknote, Gift, Lock, Percent, Printer, Smartphone, Tag, TriangleAlert, X } from 'lucide-react';
import clsx from 'clsx';
import { api, ApiError } from '@/api/client';
import type { InvoiceDto, PaymentDto, PaymentMethod, Promotion, RegisterState } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Field, Input, Modal, Notice, NumberInput, Segmented } from './ui';
import { useToast } from './toast';
import { fmtAr } from '@/lib/format';
import { uuid } from '@/lib/ids';
import { printInvoiceTicket } from '@/lib/print';

export function OpenRegisterForm({ defaultFloat, onDone }: { defaultFloat: number; onDone?: () => void }) {
  const [float, setFloat] = useState<number | null>(defaultFloat);
  const [note, setNote] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api.post('/cash/register/open', { openingFloat: float ?? 0, note: note.trim() || null }),
    onSuccess: () => {
      toast.success('Caisse ouverte', `Fond de caisse : ${fmtAr(float ?? 0)}`);
      void qc.invalidateQueries({ queryKey: ['cash'] });
      onDone?.();
    },
    onError: (e) => toast.fail(e, 'Ouverture impossible'),
  });
  return (
    <div className="col" style={{ gap: 12 }}>
      <Field label="Fond de caisse (espèces dans le tiroir)">
        <NumberInput value={float} onChange={setFloat} suffix="Ar" autoFocus />
      </Field>
      <Field label="Remarque (facultatif)">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. Fond du matin" />
      </Field>
      <Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>
        Ouvrir la caisse
      </Button>
    </div>
  );
}

export function PaymentDialog({ invoiceId, onClose }: { invoiceId: number | null; onClose: () => void }) {
  const open = invoiceId != null;
  const { can, me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const key = useRef(uuid());
  const [methodId, setMethodId] = useState<number | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [tendered, setTendered] = useState<number | null>(null);
  const [reference, setReference] = useState('');
  const [done, setDone] = useState<{ payment: PaymentDto; invoice: InvoiceDto } | null>(null);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [needsRegister, setNeedsRegister] = useState(false);

  const inv = useQuery({ queryKey: ['invoices', invoiceId], queryFn: () => api.get<{ invoice: InvoiceDto }>(`/invoices/${invoiceId}`), enabled: open });
  const methods = useQuery({ queryKey: ['payment-methods'], queryFn: () => api.get<{ methods: PaymentMethod[] }>('/payment-methods'), enabled: open, staleTime: 60_000 });
  const reg = useQuery({ queryKey: ['cash', 'register'], queryFn: () => api.get<RegisterState>('/cash/register'), enabled: open });
  const invoice = inv.data?.invoice;
  const active = useMemo(() => (methods.data?.methods ?? []).filter((m) => m.isActive), [methods.data]);
  const method = active.find((m) => m.id === methodId) ?? null;

  useEffect(() => {
    if (!open) return;
    key.current = uuid();
    setDone(null);
    setTendered(null);
    setReference('');
    setAmount(null);
    setNeedsRegister(false);
  }, [invoiceId, open]);

  useEffect(() => {
    if (!methodId && active.length) setMethodId((active.find((m) => m.kind === 'cash') ?? active[0])!.id);
  }, [active, methodId]);

  const remaining = invoice?.remaining ?? 0;
  useEffect(() => {
    if (invoice && amount == null && !done) setAmount(invoice.remaining);
  }, [invoice, amount, done]);

  const pay = useMutation({
    mutationFn: () => api.post<{ payment: PaymentDto; invoice: InvoiceDto; duplicate: boolean }>('/payments', {
      invoiceId, methodId, amount, tendered: method?.kind === 'cash' && tendered ? tendered : undefined, reference: reference.trim() || undefined, idempotencyKey: key.current,
    }),
    onSuccess: (r) => {
      setDone(r);
      key.current = uuid(); // un éventuel paiement suivant (solde) aura sa propre clé
      void qc.invalidateQueries();
      toast.success(r.invoice.status === 'paid' ? 'Facture soldée' : 'Paiement enregistré', `${fmtAr(r.payment.amount)} · ${r.payment.method}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'register_closed') setNeedsRegister(true);
      else if (e instanceof ApiError && e.isNetwork) toast.error('Réseau indisponible', 'Le paiement n’a pas été enregistré. Vous pouvez réessayer : un double paiement est impossible.');
      else toast.fail(e, 'Paiement refusé');
    },
  });

  const amt = amount ?? 0;
  const partialOk = me?.cash.allowPartialPayment ?? true;
  const change = method?.kind === 'cash' && tendered != null && tendered >= amt ? tendered - amt : null;
  const quick = useMemo(() => {
    const c = [amt, Math.ceil(amt / 1000) * 1000, Math.ceil(amt / 5000) * 5000, Math.ceil(amt / 10000) * 10000, Math.ceil(amt / 20000) * 20000];
    return [...new Set(c)].filter((x) => x >= amt && x > 0).slice(0, 4);
  }, [amt]);
  const registerClosed = needsRegister || (reg.data && !reg.data.open && reg.data.requireOpenRegister);
  const refMissing = !!method?.requiresReference && reference.trim().length < 3;
  const invalidAmount = !amt || amt > remaining || (!partialOk && amt !== remaining);
  const blocked = !invoice || invoice.status !== 'open' || invoice.needsReview || registerClosed || refMissing || invalidAmount || !method || (method.kind === 'cash' && tendered != null && tendered < amt);

  return (
    <>
      <Modal open={open} onClose={onClose} title={done ? 'Paiement enregistré' : 'Encaisser'} subtitle={invoice ? `${invoice.number}${invoice.customerName ? ` · ${invoice.customerName}` : ''}${invoice.tableName ? ` · ${invoice.tableName}` : ''}` : undefined}
        footer={done ? (
          <>
            <Button variant="ghost" onClick={onClose}>Fermer</Button>
            {done.invoice.remaining > 0 && <Button onClick={() => { setDone(null); setAmount(null); setTendered(null); setReference(''); }}>Encaisser le reste ({fmtAr(done.invoice.remaining)})</Button>}
            <Button variant="primary" onClick={() => void printInvoiceTicket(done.invoice.id).catch((e) => toast.fail(e, 'Impression impossible'))}><Printer size={16} /> Imprimer le ticket</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Annuler</Button>
            <Button variant="primary" size="lg" disabled={blocked} loading={pay.isPending} onClick={() => pay.mutate()}>Encaisser {fmtAr(amt)}</Button>
          </>
        )}>
        {!invoice ? <div className="faint">Chargement…</div> : done ? (
          <div className="col" style={{ alignItems: 'center', textAlign: 'center', gap: 10, padding: '14px 0' }}>
            <div style={{ width: 64, height: 64, borderRadius: 22, display: 'grid', placeItems: 'center', background: 'var(--ok-soft)', color: 'var(--ok)' }}><BadgeCheck size={34} /></div>
            <div style={{ fontSize: 28, fontWeight: 780 }} className="tnum">{fmtAr(done.payment.amount)}</div>
            <div className="muted">{done.payment.method}{done.payment.reference ? ` · réf. ${done.payment.reference}` : ''}</div>
            {done.payment.changeGiven ? <Notice tone="brand" icon={<Banknote size={18} />}>Monnaie à rendre : <b>{fmtAr(done.payment.changeGiven)}</b></Notice> : null}
            <Badge tone={done.invoice.status === 'paid' ? 'ok' : 'warn'} dot>{done.invoice.status === 'paid' ? 'Facture soldée' : `Reste dû ${fmtAr(done.invoice.remaining)}`}</Badge>
          </div>
        ) : (
          <div className="col" style={{ gap: 16 }}>
            <div className="card" style={{ background: 'var(--surface-2)', padding: '4px 16px' }}>
              {invoice.lines.filter((l) => !l.voided).map((l) => (
                <div key={l.id} className="row between" style={{ padding: '9px 0', borderBottom: '1px solid var(--line)', gap: 10 }}>
                  <span className="grow ellipsis" style={{ color: l.kind === 'discount' ? 'var(--ok)' : undefined }}>{l.qty > 1 ? `${l.qty} × ` : ''}{l.label}</span>
                  <b className="tnum" style={{ color: l.kind === 'discount' ? 'var(--ok)' : undefined }}>{fmtAr(l.total)}</b>
                  {l.kind === 'discount' && invoice.status === 'open' && can('discounts.apply') && (
                    <button className="btn btn-ghost btn-sm btn-icon" aria-label="Retirer la remise" onClick={() => {
                      const reason = window.prompt('Motif du retrait de la remise ?', 'Remise retirée');
                      if (reason) api.del(`/invoices/${invoice.id}/lines/${l.id}?reason=${encodeURIComponent(reason)}`).then(() => qc.invalidateQueries()).catch((e) => toast.fail(e));
                    }}><X size={14} /></button>
                  )}
                </div>
              ))}
              <div className="row between" style={{ padding: '10px 0', fontWeight: 700 }}><span>Total</span><span className="tnum">{fmtAr(invoice.total)}</span></div>
              {invoice.paidAmount > 0 && <div className="row between muted" style={{ paddingBottom: 10 }}><span>Déjà payé</span><span className="tnum">{fmtAr(invoice.paidAmount)}</span></div>}
              <div className="row between" style={{ padding: '10px 0 12px', borderTop: '1px solid var(--line)' }}>
                <span style={{ fontWeight: 650 }}>Reste dû</span>
                <span className="tnum" style={{ fontSize: 24, fontWeight: 780, color: 'var(--brand-text)' }}>{fmtAr(remaining)}</span>
              </div>
            </div>

            {invoice.status === 'open' && (can('discounts.apply') || (me?.loyalty.enabled && invoice.customerId && can('loyalty.manage'))) && (
              <div className="row gap-8 wrap">
                {can('discounts.apply') && <Button size="sm" variant="ghost" onClick={() => setDiscountOpen(true)}><Percent size={15} /> Remise / promotion</Button>}
                {me?.loyalty.enabled && invoice.customerId && <Button size="sm" variant="ghost" onClick={() => setRedeemOpen(true)}><Gift size={15} /> Utiliser des points</Button>}
              </div>
            )}

            {invoice.needsReview && <ReviewForm invoice={invoice} />}
            {registerClosed && (
              <Notice tone="warn" icon={<Lock size={18} />}>
                <b>La caisse est fermée.</b> Ouvrez-la pour enregistrer un paiement.
                {can('cash.register') ? <div style={{ marginTop: 12 }}><OpenRegisterForm defaultFloat={reg.data?.defaultFloat ?? 0} onDone={() => setNeedsRegister(false)} /></div> : <div className="muted" style={{ marginTop: 4 }}>Demandez au caissier ou au gérant de l’ouvrir.</div>}
              </Notice>
            )}

            {invoice.status === 'open' && !invoice.needsReview && !registerClosed && (
              <>
                <div className="field">
                  <label>Moyen de paiement</label>
                  <div className="chips">
                    {active.map((m) => (
                      <button key={m.id} className={clsx('chip', methodId === m.id && 'active')} onClick={() => { setMethodId(m.id); setTendered(null); }} style={{ height: 44, padding: '0 18px', fontSize: 14.5 }}>
                        {m.kind === 'cash' ? <Banknote size={16} /> : m.kind === 'mobile' ? <Smartphone size={16} /> : <Tag size={16} />}{m.name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="form-grid">
                  <Field label="Montant à encaisser" hint={partialOk ? (amt < remaining ? 'Paiement partiel' : undefined) : 'Le paiement partiel est désactivé'} error={amt > remaining ? `Maximum ${fmtAr(remaining)}` : null}>
                    <NumberInput value={amount} onChange={setAmount} suffix="Ar" className="input-lg" />
                  </Field>
                  {method?.kind === 'cash' ? (
                    <Field label="Montant remis par le client" hint={change != null ? undefined : 'Facultatif — calcule la monnaie à rendre'}>
                      <NumberInput value={tendered} onChange={setTendered} suffix="Ar" className="input-lg" />
                    </Field>
                  ) : (
                    <Field label={method?.requiresReference ? 'Référence de la transaction *' : 'Référence (facultatif)'} hint={method?.requiresReference ? 'Numéro reçu par SMS' : undefined}>
                      <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="ex. MV240101.1234" />
                    </Field>
                  )}
                </div>
                {method?.kind === 'cash' && (
                  <div className="row wrap gap-8">
                    {quick.map((q) => <button key={q} className="chip" onClick={() => setTendered(q)}>{q === amt ? 'Compte juste' : fmtAr(q)}</button>)}
                    {change != null && change > 0 && <Badge tone="brand" className="">Monnaie à rendre : {fmtAr(change)}</Badge>}
                  </div>
                )}
                {amt < remaining && amt > 0 && partialOk && <Notice icon={<TriangleAlert size={16} />}>Il restera <b>{fmtAr(remaining - amt)}</b> à payer sur cette facture.</Notice>}
              </>
            )}
            {invoice.status === 'paid' && <Notice tone="ok" icon={<BadgeCheck size={18} />}>Cette facture est soldée.</Notice>}
          </div>
        )}
      </Modal>
      {invoice && <DiscountModal open={discountOpen} onClose={() => setDiscountOpen(false)} invoice={invoice} />}
      {invoice && redeemOpen && <RedeemModal onClose={() => setRedeemOpen(false)} invoice={invoice} />}
    </>
  );
}

function ReviewForm({ invoice }: { invoice: InvoiceDto }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [amount, setAmount] = useState<number | null>(invoice.total || null);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/sessions/${invoice.sessionId}/validate-amount`, { amount: amount ?? 0, reason }),
    onSuccess: () => { toast.success('Montant validé'); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Notice tone="warn" icon={<TriangleAlert size={18} />}>
      <b>Montant à valider.</b> La durée dépasse la grille tarifaire et aucun tarif « minutes supplémentaires » n’est configuré : le montant provisoire ({fmtAr(invoice.total)}) ne peut pas être encaissé tel quel.
      {can('sessions.override_price') ? (
        <div className="col" style={{ marginTop: 12, gap: 10 }}>
          <div className="form-grid">
            <Field label="Montant à facturer"><NumberInput value={amount} onChange={setAmount} suffix="Ar" /></Field>
            <Field label="Motif"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. 1 h 15 — tarif convenu" /></Field>
          </div>
          <div><Button variant="primary" size="sm" loading={m.isPending} disabled={amount == null || reason.trim().length < 3} onClick={() => m.mutate()}>Valider le montant</Button></div>
        </div>
      ) : <div className="muted" style={{ marginTop: 4 }}>Un responsable doit valider le montant (il peut le faire à distance depuis son téléphone).</div>}
    </Notice>
  );
}

function DiscountModal({ open, onClose, invoice }: { open: boolean; onClose: () => void; invoice: InvoiceDto }) {
  const toast = useToast();
  const qc = useQueryClient();
  const promos = useQuery({ queryKey: ['tariffs', 'promotions'], queryFn: () => api.get<{ promotions: Promotion[] }>('/tariffs/promotions'), enabled: open });
  const [kind, setKind] = useState<'percent' | 'fixed'>('percent');
  const [value, setValue] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const apply = useMutation({
    mutationFn: (body: object) => api.post(`/invoices/${invoice.id}/discount`, body),
    onSuccess: () => { toast.success('Remise appliquée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Remise refusée'),
  });
  const list = (promos.data?.promotions ?? []).filter((p) => p.isActive && p.applicableNow !== false);
  return (
    <Modal open={open} onClose={onClose} title="Remise / promotion" subtitle={`${invoice.number} · total ${fmtAr(invoice.total)}`} size="narrow">
      <div className="col" style={{ gap: 14 }}>
        {list.length > 0 && (
          <div className="col" style={{ gap: 8 }}>
            <span className="label">Promotions disponibles</span>
            {list.map((p) => (
              <button key={p.id} className="btn btn-outline btn-block" style={{ justifyContent: 'space-between' }} disabled={apply.isPending} onClick={() => apply.mutate({ promotionId: p.id })}>
                <span>{p.name}</span><Badge tone="brand">{p.discountKind === 'percent' ? `-${p.value} %` : `-${fmtAr(p.value)}`}</Badge>
              </button>
            ))}
          </div>
        )}
        <div className="col" style={{ gap: 10 }}>
          <span className="label">Remise manuelle (motif obligatoire)</span>
          <Segmented value={kind} onChange={setKind} options={[{ value: 'percent', label: 'Pourcentage' }, { value: 'fixed', label: 'Montant' }]} />
          <NumberInput value={value} onChange={setValue} max={kind === 'percent' ? 100 : undefined} suffix={kind === 'percent' ? '%' : 'Ar'} placeholder="Valeur" />
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (ex. client fidèle, geste commercial)" />
          <Button variant="primary" loading={apply.isPending} disabled={!value || reason.trim().length < 3} onClick={() => apply.mutate({ kind, value, reason })}>Appliquer la remise</Button>
        </div>
      </div>
    </Modal>
  );
}

function RedeemModal({ onClose, invoice }: { onClose: () => void; invoice: InvoiceDto }) {
  const toast = useToast();
  const qc = useQueryClient();
  const c = useQuery({ queryKey: ['customers', 'detail', invoice.customerId], queryFn: () => api.get<{ customer: { name: string; loyaltyPoints: number } }>(`/customers/${invoice.customerId}`) });
  const rw = useQuery({ queryKey: ['loyalty', 'rewards'], queryFn: () => api.get<{ rewards: { id: number; name: string; pointsCost: number; discountKind: 'fixed' | 'percent'; value: number; isActive: boolean }[] }>('/loyalty/rewards') });
  const pts = c.data?.customer.loyaltyPoints ?? 0;
  const use = useMutation({
    mutationFn: (rewardId: number) => api.post('/loyalty/redeem', { customerId: invoice.customerId, rewardId, invoiceId: invoice.id }),
    onSuccess: () => { toast.success('Récompense appliquée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Récompense refusée'),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title="Utiliser des points" subtitle={c.data ? `${c.data.customer.name} — ${pts} points disponibles` : undefined}>
      <div className="col" style={{ gap: 8 }}>
        {(rw.data?.rewards ?? []).filter((r) => r.isActive).map((r) => (
          <button key={r.id} className="btn btn-outline btn-block" style={{ justifyContent: 'space-between', height: 'auto', padding: '12px 16px' }} disabled={pts < r.pointsCost || use.isPending} onClick={() => use.mutate(r.id)}>
            <span style={{ textAlign: 'left' }}><b>{r.name}</b><div className="faint" style={{ fontSize: 12, fontWeight: 500 }}>{r.discountKind === 'percent' ? `${r.value} % de remise` : `${fmtAr(r.value)} de remise`}</div></span>
            <Badge tone={pts >= r.pointsCost ? 'brand' : undefined}>{r.pointsCost} pts</Badge>
          </button>
        ))}
        {rw.data && !rw.data.rewards.some((r) => r.isActive) && <div className="muted">Aucune récompense définie (Paramètres → Fidélité).</div>}
      </div>
    </Modal>
  );
}
