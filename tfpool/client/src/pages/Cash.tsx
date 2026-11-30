import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, Banknote, Lock, LockOpen, Plus, Printer, ReceiptText, Search, Undo2, Ban, TriangleAlert, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { api, qs } from '@/api/client';
import type { InvoiceDto, InvoiceListItem, Paged, PaymentDto, PaymentMethod, RegisterDto, RegisterState } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, NumberInput, Segmented, Select, Skeleton, Tabs } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { OpenRegisterForm, PaymentDialog } from '@/components/PaymentDialog';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDateTime, fmtTime, todayYmd } from '@/lib/format';
import { printInvoiceTicket } from '@/lib/print';
import { uuid } from '@/lib/ids';
import '@/styles/tables.css';

type Tab = 'encaisser' | 'poste' | 'transactions' | 'historique';

export default function CashPage() {
  const { can } = useAuth();
  const reg = useQuery({ queryKey: ['cash', 'register'], queryFn: () => api.get<RegisterState>('/cash/register') });
  const tabs = [
    can('payments.create', 'cash.view') && { value: 'encaisser' as Tab, label: 'À encaisser' },
    can('cash.view', 'payments.create', 'cash.register') && { value: 'poste' as Tab, label: 'Poste de caisse' },
    can('cash.view') && { value: 'transactions' as Tab, label: 'Transactions' },
    can('cash.history') && { value: 'historique' as Tab, label: 'Historique des caisses' },
  ].filter(Boolean) as { value: Tab; label: string }[];
  const [tab, setTab] = useState<Tab>(tabs[0]?.value ?? 'encaisser');
  const [pay, setPay] = useState<number | null>(null);
  const open = reg.data?.open;

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Caisse</h1>
          <p>Encaissements, poste de caisse, annulations et remboursements — chaque opération est liée à son auteur.</p>
        </div>
        {reg.data && (open ? (
          <Badge tone="ok" dot>Caisse ouverte depuis {fmtTime(open.openedAt)} · {open.openedBy}</Badge>
        ) : (
          <Badge tone="warn" dot>Caisse fermée</Badge>
        ))}
      </div>
      {reg.data && !open && reg.data.requireOpenRegister && tab !== 'poste' && can('cash.register') && (
        <Notice tone="warn" icon={<Lock size={18} />}>La caisse est fermée : aucun paiement ne peut être enregistré. <button className="btn btn-sm btn-primary" style={{ marginLeft: 10 }} onClick={() => setTab('poste')}>Ouvrir la caisse</button></Notice>
      )}
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'encaisser' && <InvoicesTab onPay={setPay} />}
      {tab === 'poste' && <RegisterTab state={reg.data} loading={reg.isLoading} />}
      {tab === 'transactions' && <TransactionsTab />}
      {tab === 'historique' && <HistoryTab />}
      <PaymentDialog invoiceId={pay} onClose={() => setPay(null)} />
    </div>
  );
}

/* ───────────── À encaisser ───────────── */
function InvoicesTab({ onPay }: { onPay: (id: number) => void }) {
  const { can } = useAuth();
  const [status, setStatus] = useState<'unpaid' | 'paid' | ''>('unpaid');
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [manual, setManual] = useState(false);
  const q = useDebounced(text.trim());
  const list = useQuery({ queryKey: ['invoices', 'list', status, q, offset], queryFn: () => api.get<Paged<InvoiceListItem>>(`/invoices${qs({ status: status || undefined, q, limit: 25, offset })}`), placeholderData: (p) => p });
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <Segmented value={status} onChange={(v) => { setStatus(v); setOffset(0); }} options={[{ value: 'unpaid', label: 'À payer' }, { value: 'paid', label: 'Soldées' }, { value: '', label: 'Toutes' }]} />
          <div className="input-with-icon" style={{ flex: '1 1 200px' }}><Search size={16} /><Input value={text} onChange={(e) => { setText(e.target.value); setOffset(0); }} placeholder="N° de facture ou client…" /></div>
          {can('payments.create') && <Button variant="outline" onClick={() => setManual(true)}><Plus size={16} /> Facture libre</Button>}
        </div>
      </div>
      {list.isLoading ? <div className="card-body"><Skeleton h={180} /></div> : !list.data?.items.length ? (
        <Empty icon={<ReceiptText size={24} />} title={status === 'unpaid' ? 'Rien à encaisser' : 'Aucune facture'}>{status === 'unpaid' ? 'Les sessions terminées et les commandes à payer apparaissent ici.' : 'Aucune facture ne correspond à ces critères.'}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Facture</th><th>Client / lieu</th><th>Émise</th><th className="r">Total</th><th className="r">Reste dû</th><th /></tr></thead>
            <tbody>
              {list.data.items.map((i) => (
                <tr key={i.id} className={clsx('clickable', i.status === 'void' && 'is-void')} onClick={() => onPay(i.id)}>
                  <td><b>{i.number}</b><div className="faint" style={{ fontSize: 12 }}>{{ session: 'Billard', order: 'Commandes', manual: 'Facture libre', tournament: 'Tournoi' }[i.kind] ?? i.kind}</div></td>
                  <td>{i.customerName ?? <span className="faint">—</span>}{i.tableName && <span className="faint"> · {i.tableName}</span>}</td>
                  <td className="muted">{fmtDateTime(i.issuedAt)}</td>
                  <td className="r tnum">{fmtAr(i.total)}</td>
                  <td className="r tnum"><b style={{ color: i.remaining > 0 ? 'var(--warn)' : 'var(--ok)' }}>{fmtAr(i.remaining)}</b></td>
                  <td className="r">{i.needsReview ? <Badge tone="warn">À valider</Badge> : i.status === 'paid' ? <Badge tone="ok">Soldée</Badge> : i.status === 'void' ? <Badge tone="bad">Annulée</Badge> : <Button size="sm" variant="primary" onClick={(e) => { e.stopPropagation(); onPay(i.id); }}>Encaisser</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={25} offset={offset} onChange={setOffset} /></div>
      <ManualInvoiceModal open={manual} onClose={() => setManual(false)} onCreated={(id) => { setManual(false); onPay(id); }} />
    </div>
  );
}

function ManualInvoiceModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const [price, setPrice] = useState<number | null>(null);
  const [qty, setQty] = useState<number | null>(1);
  const [name, setName] = useState('');
  const m = useMutation({
    mutationFn: () => api.post<{ id: number }>('/invoices', { customerName: name.trim() || null, lines: [{ label: label.trim(), qty: qty ?? 1, unitPrice: price ?? 0, stream: 'other' }] }),
    onSuccess: (r) => { void qc.invalidateQueries(); setLabel(''); setPrice(null); setQty(1); setName(''); onCreated(r.id); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open={open} onClose={onClose} title="Facture libre" subtitle="Pour une prestation qui n’est ni une partie ni une commande (location de queue, etc.)" size="narrow"
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={!label.trim() || !price} onClick={() => m.mutate()}>Créer et encaisser</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Désignation"><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ex. Location de queue" autoFocus /></Field>
        <div className="form-grid"><Field label="Prix unitaire"><NumberInput value={price} onChange={setPrice} suffix="Ar" /></Field><Field label="Quantité"><NumberInput value={qty} onChange={setQty} min={1} max={999} /></Field></div>
        <Field label="Client (facultatif)"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

/* ───────────── Poste de caisse ───────────── */
function RegisterTab({ state, loading }: { state?: RegisterState; loading: boolean }) {
  const { can } = useAuth();
  const [move, setMove] = useState(false);
  const [close, setClose] = useState(false);
  if (loading || !state) return <Skeleton h={260} r={20} />;
  const o = state.open;
  if (!o) {
    return (
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card card-pad">
          <div className="row" style={{ marginBottom: 14 }}><div className="avatar brand"><LockOpen size={18} /></div><div><div className="card-title">Ouvrir la caisse</div><div className="card-sub">Comptez le fond de caisse avant de commencer.</div></div></div>
          {can('cash.register') ? <OpenRegisterForm defaultFloat={state.defaultFloat} /> : <Notice tone="warn" icon={<Lock size={18} />}>Vous n’avez pas l’autorisation d’ouvrir la caisse.</Notice>}
        </div>
        {state.lastClosed && <LastClosed r={state.lastClosed} />}
      </div>
    );
  }
  const t = o.totals;
  const others = t.byMethod.filter((m) => m.kind !== 'cash');
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="kpi-grid">
        <div className="card kpi span-3 half"><div className="k-label"><span className="ico"><Wallet size={15} /></span>Fond de caisse</div><div className="k-value">{fmtAr(t.openingFloat, false)}<small>Ar</small></div><div className="k-sub">Ouverte {fmtDateTime(o.openedAt)}</div></div>
        <div className="card kpi span-3 half"><div className="k-label"><span className="ico"><Banknote size={15} /></span>Espèces encaissées</div><div className="k-value">{fmtAr(t.cashNet, false)}<small>Ar</small></div><div className="k-sub">net des remboursements</div></div>
        <div className="card kpi span-3 half"><div className="k-label"><span className="ico"><ArrowDownLeft size={15} /></span>Hors espèces</div><div className="k-value">{fmtAr(others.reduce((a, m) => a + m.net, 0), false)}<small>Ar</small></div><div className="k-sub">mobile money, autres</div></div>
        <div className="card kpi span-3 half hero"><div className="k-label"><span className="ico"><Wallet size={15} /></span>Solde théorique (espèces)</div><div className="k-value">{fmtAr(t.expectedCash, false)}<small>Ar</small></div><div className="k-sub">fond + espèces ± mouvements</div></div>
      </div>
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><div><div className="card-title">Encaissements par moyen de paiement</div><div className="card-sub">{t.byMethod.reduce((a, m) => a + m.count, 0)} opération(s) sur ce poste</div></div></div>
          <div className="card-body">
            {t.byMethod.map((m) => (
              <div key={m.methodId} className="tx-row">
                <div className="grow"><b>{m.name}</b><div className="faint" style={{ fontSize: 12 }}>{m.count} opération(s){m.refunds > 0 ? ` · remboursé ${fmtAr(m.refunds)}` : ''}</div></div>
                <div className="tx-amount">{fmtAr(m.net)}</div>
              </div>
            ))}
            <div className="tx-row" style={{ borderTop: '1px solid var(--line-strong)' }}><div className="grow"><b>Total encaissé</b></div><div className="tx-amount">{fmtAr(t.totalCollected)}</div></div>
          </div>
        </div>
        <div className="card">
          <div className="card-head"><div><div className="card-title">Mouvements de caisse</div><div className="card-sub">Entrées et sorties d’espèces hors ventes</div></div>{can('cash.register') && <Button size="sm" onClick={() => setMove(true)}><Plus size={15} /> Mouvement</Button>}</div>
          <div className="card-body">
            {o.movements.length === 0 ? <div className="faint" style={{ padding: '8px 0' }}>Aucun mouvement.</div> : o.movements.map((m) => (
              <div key={m.id} className="tx-row"><div className={clsx('tx-ico', m.kind === 'in' ? 'in' : 'out')}>{m.kind === 'in' ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}</div><div className="grow"><b>{m.reason}</b><div className="faint" style={{ fontSize: 12 }}>{fmtTime(m.at)} · {m.user}</div></div><div className="tx-amount">{m.kind === 'in' ? '+' : '−'}{fmtAr(m.amount)}</div></div>
            ))}
          </div>
        </div>
      </div>
      {can('cash.register') && <div><Button variant="danger" size="lg" onClick={() => setClose(true)}><Lock size={17} /> Fermer la caisse</Button></div>}
      <MovementModal open={move} onClose={() => setMove(false)} expected={t.expectedCash} />
      <CloseModal open={close} onClose={() => setClose(false)} expected={t.expectedCash} state={state} />
    </div>
  );
}

function LastClosed({ r }: { r: RegisterDto }) {
  return (
    <div className="card card-pad">
      <div className="card-title">Dernière fermeture</div>
      <div className="card-sub">{r.closedAt ? fmtDateTime(r.closedAt) : ''} · {r.closedBy}</div>
      <div className="end-recap" style={{ marginTop: 14 }}>
        <div className="row between"><span className="muted">Attendu</span><b className="tnum">{fmtAr(r.expectedCash ?? 0)}</b></div>
        <div className="row between"><span className="muted">Compté</span><b className="tnum">{fmtAr(r.countedCash ?? 0)}</b></div>
        <div className="row between"><span className="muted">Écart</span><DiffBadge d={r.difference ?? 0} /></div>
        {r.closingNote && <div className="faint" style={{ fontSize: 13 }}>« {r.closingNote} »</div>}
      </div>
    </div>
  );
}

const DiffBadge = ({ d }: { d: number }) => <Badge tone={d === 0 ? 'ok' : d < 0 ? 'bad' : 'warn'}>{d === 0 ? 'Aucun écart' : `${d > 0 ? '+' : ''}${fmtAr(d)}`}</Badge>;

function MovementModal({ open, onClose, expected }: { open: boolean; onClose: () => void; expected: number }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [kind, setKind] = useState<'in' | 'out'>('out');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/cash/movements', { kind, amount, reason: reason.trim() }),
    onSuccess: () => { toast.success('Mouvement enregistré'); void qc.invalidateQueries(); setAmount(null); setReason(''); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open={open} onClose={onClose} title="Mouvement de caisse" subtitle={`Espèces théoriques dans le tiroir : ${fmtAr(expected)}`} size="narrow"
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={!amount || reason.trim().length < 3} onClick={() => m.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Segmented value={kind} onChange={setKind} options={[{ value: 'out', label: 'Sortie d’espèces' }, { value: 'in', label: 'Entrée d’espèces' }]} />
        <Field label="Montant"><NumberInput value={amount} onChange={setAmount} suffix="Ar" autoFocus /></Field>
        <Field label="Motif (obligatoire)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={kind === 'out' ? 'ex. achat de glaçons' : 'ex. appoint de monnaie'} /></Field>
      </div>
    </Modal>
  );
}

function CloseModal({ open, onClose, expected, state }: { open: boolean; onClose: () => void; expected: number; state: RegisterState }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [counted, setCounted] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [done, setDone] = useState<{ expectedCash: number; countedCash: number; difference: number; warnings: { openSessions: number; unpaidInvoices: number } } | null>(null);
  const diff = counted == null ? null : counted - expected;
  const m = useMutation({
    mutationFn: () => api.post<NonNullable<typeof done>>('/cash/register/close', { countedCash: counted ?? 0, note: note.trim() || undefined }),
    onSuccess: (r) => { setDone(r); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Fermeture impossible'),
  });
  const close = () => { setDone(null); setCounted(null); setNote(''); onClose(); };
  void state;
  return (
    <Modal open={open} onClose={close} title={done ? 'Caisse fermée' : 'Fermer la caisse'} subtitle={done ? undefined : 'Comptez les espèces présentes dans le tiroir et saisissez le montant réel.'}
      footer={done ? <Button variant="primary" onClick={close}>Terminer</Button> : <><Button variant="ghost" onClick={close}>Annuler</Button><Button variant="danger" size="lg" loading={m.isPending} disabled={counted == null || (diff !== 0 && note.trim().length < 3)} onClick={() => m.mutate()}>Fermer la caisse</Button></>}>
      {done ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="end-recap">
            <div className="row between"><span className="muted">Solde théorique</span><b className="tnum">{fmtAr(done.expectedCash)}</b></div>
            <div className="row between"><span className="muted">Montant compté</span><b className="tnum">{fmtAr(done.countedCash)}</b></div>
            <div className="row between"><span className="muted">Écart</span><DiffBadge d={done.difference} /></div>
          </div>
          {done.warnings.openSessions > 0 && <Notice tone="warn" icon={<TriangleAlert size={18} />}>{done.warnings.openSessions} session(s) de billard encore en cours.</Notice>}
          {done.warnings.unpaidInvoices > 0 && <Notice icon={<ReceiptText size={18} />}>{done.warnings.unpaidInvoices} facture(s) restent à encaisser (elles seront payables dans le prochain poste).</Notice>}
        </div>
      ) : (
        <div className="col" style={{ gap: 14 }}>
          <div className="end-recap"><div className="row between"><span className="muted">Solde théorique des espèces</span><b className="tnum" style={{ fontSize: 20 }}>{fmtAr(expected)}</b></div></div>
          <Field label="Espèces réellement présentes"><NumberInput value={counted} onChange={setCounted} suffix="Ar" className="input-lg" autoFocus /></Field>
          {diff != null && <div className="row between"><span className="muted">Écart calculé</span><DiffBadge d={diff} /></div>}
          <Field label={diff ? 'Explication de l’écart (obligatoire)' : 'Remarque (facultatif)'}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. erreur de rendu monnaie" /></Field>
        </div>
      )}
    </Modal>
  );
}

/* ───────────── Transactions ───────────── */
function TransactionsTab() {
  const { can } = useAuth();
  const toast = useToast();
  const [from, setFrom] = useState(todayYmd());
  const [to, setTo] = useState(todayYmd());
  const [methodId, setMethodId] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [act, setAct] = useState<{ type: 'void' | 'refund'; p: PaymentDto } | null>(null);
  const q = useDebounced(text.trim());
  const methods = useQuery({ queryKey: ['payment-methods'], queryFn: () => api.get<{ methods: PaymentMethod[] }>('/payment-methods'), staleTime: 60_000 });
  const list = useQuery({ queryKey: ['cash', 'payments', from, to, methodId, kind, status, q, offset], queryFn: () => api.get<Paged<PaymentDto>>(`/payments${qs({ from, to, methodId, kind, status, q, limit: 30, offset })}`), placeholderData: (p) => p });
  const total = useMemo(() => (list.data?.items ?? []).filter((p) => p.status === 'valid').reduce((a, p) => a + (p.kind === 'refund' ? -p.amount : p.amount), 0), [list.data]);
  const r = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <Input type="date" value={from} onChange={(e) => r(setFrom)(e.target.value)} aria-label="Du" />
          <Input type="date" value={to} onChange={(e) => r(setTo)(e.target.value)} aria-label="Au" />
          <Select value={methodId} onChange={(e) => r(setMethodId)(e.target.value)}><option value="">Tous les moyens</option>{(methods.data?.methods ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          <Select value={kind} onChange={(e) => r(setKind)(e.target.value)}><option value="">Paiements et remboursements</option><option value="payment">Paiements</option><option value="refund">Remboursements</option></Select>
          <Select value={status} onChange={(e) => r(setStatus)(e.target.value)}><option value="">Tous les états</option><option value="valid">Valides</option><option value="voided">Annulés</option></Select>
          <div className="input-with-icon" style={{ flex: '1 1 180px' }}><Search size={16} /><Input value={text} onChange={(e) => r(setText)(e.target.value)} placeholder="Facture, client, référence…" /></div>
        </div>
        <div className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>Encaissé net sur cette page : <b className="tnum" style={{ color: 'var(--text)' }}>{fmtAr(total)}</b></div>
      </div>
      {list.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !list.data?.items.length ? <Empty icon={<Banknote size={24} />} title="Aucune transaction">Aucune transaction sur cette période.</Empty> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Heure</th><th>Facture</th><th>Moyen</th><th>Par</th><th className="r">Montant</th><th /></tr></thead>
            <tbody>
              {list.data.items.map((p) => (
                <tr key={p.id} className={clsx(p.status === 'voided' && 'is-void')}>
                  <td className="muted">{fmtDateTime(p.at)}</td>
                  <td><b>{p.invoiceNumber}</b>{p.customerName && <div className="faint" style={{ fontSize: 12 }}>{p.customerName}</div>}</td>
                  <td>{p.method}{p.reference && <div className="faint" style={{ fontSize: 12 }}>réf. {p.reference}</div>}</td>
                  <td className="muted">{p.user}{p.status === 'voided' && <div style={{ fontSize: 12 }}>annulé par {p.voidedBy} — {p.voidReason}</div>}{p.kind === 'refund' && p.reason && <div style={{ fontSize: 12 }}>{p.reason}</div>}</td>
                  <td className="r tnum"><b style={{ color: p.kind === 'refund' ? 'var(--bad)' : undefined }}>{p.kind === 'refund' ? '−' : ''}{fmtAr(p.amount)}</b>{p.kind === 'refund' && <div><Badge tone="warn">Remboursement</Badge></div>}{p.status === 'voided' && <div><Badge tone="bad">Annulé</Badge></div>}</td>
                  <td className="r">
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                      <Button size="sm" variant="ghost" icon title="Ticket" aria-label="Imprimer le ticket" onClick={() => void printInvoiceTicket(p.invoiceId).catch((e) => toast.fail(e))}><Printer size={15} /></Button>
                      {p.kind === 'payment' && p.status === 'valid' && can('payments.void') && <Button size="sm" variant="ghost" icon title="Annuler" aria-label="Annuler le paiement" onClick={() => setAct({ type: 'void', p })}><Ban size={15} /></Button>}
                      {p.kind === 'payment' && p.status === 'valid' && can('payments.refund') && <Button size="sm" variant="ghost" icon title="Rembourser" aria-label="Rembourser" onClick={() => setAct({ type: 'refund', p })}><Undo2 size={15} /></Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={30} offset={offset} onChange={setOffset} /></div>
      <PaymentActionModal act={act} onClose={() => setAct(null)} />
    </div>
  );
}

function PaymentActionModal({ act, onClose }: { act: { type: 'void' | 'refund'; p: PaymentDto } | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const key = useMemo(() => uuid(), [act]);
  const p = act?.p;
  const m = useMutation({
    mutationFn: () => (act!.type === 'void' ? api.post<{ invoice: InvoiceDto }>(`/payments/${p!.id}/void`, { reason: reason.trim() }) : api.post<{ invoice: InvoiceDto }>(`/payments/${p!.id}/refund`, { amount: amount ?? p!.amount, reason: reason.trim(), idempotencyKey: key })),
    onSuccess: () => { toast.success(act!.type === 'void' ? 'Paiement annulé' : 'Remboursement enregistré', 'L’opération reste visible dans l’historique.'); void qc.invalidateQueries(); setReason(''); setAmount(null); onClose(); },
    onError: (e) => toast.fail(e),
  });
  if (!act || !p) return null;
  return (
    <Modal open onClose={onClose} title={act.type === 'void' ? 'Annuler le paiement' : 'Rembourser'} subtitle={`${p.invoiceNumber} · ${fmtAr(p.amount)} · ${p.method}`} size="narrow"
      footer={<><Button variant="ghost" onClick={onClose}>Retour</Button><Button variant="danger" loading={m.isPending} disabled={reason.trim().length < 3 || (act.type === 'refund' && (!amount || amount > p.amount))} onClick={() => m.mutate()}>{act.type === 'void' ? 'Annuler le paiement' : `Rembourser ${fmtAr(amount ?? 0)}`}</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Notice tone="warn" icon={<TriangleAlert size={18} />}>{act.type === 'void' ? 'Le paiement est marqué « annulé » (jamais supprimé) et la facture redevient à payer. Possible uniquement tant que le poste de caisse d’origine est ouvert.' : 'Un remboursement est une écriture distincte, enregistrée dans le poste de caisse courant. La facture redevient à payer pour le montant remboursé.'}</Notice>
        {act.type === 'refund' && <Field label="Montant à rembourser"><NumberInput value={amount ?? p.amount} onChange={setAmount} suffix="Ar" max={p.amount} /></Field>}
        <Field label="Motif (obligatoire, tracé)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. erreur de saisie, client mécontent…" autoFocus /></Field>
      </div>
    </Modal>
  );
}

/* ───────────── Historique des caisses ───────────── */
function HistoryTab() {
  const [offset, setOffset] = useState(0);
  const list = useQuery({ queryKey: ['cash', 'registers', offset], queryFn: () => api.get<Paged<RegisterDto & { totalCollected: number }>>(`/cash/registers${qs({ limit: 20, offset })}`) });
  if (list.isLoading) return <Skeleton h={200} r={20} />;
  return (
    <div className="card">
      {!list.data?.items.length ? <Empty icon={<Wallet size={24} />} title="Aucun poste de caisse">L’historique des ouvertures et fermetures apparaîtra ici.</Empty> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Ouverture</th><th>Fermeture</th><th className="r">Fond</th><th className="r">Encaissé</th><th className="r">Attendu</th><th className="r">Compté</th><th>Écart</th></tr></thead>
            <tbody>
              {list.data.items.map((r) => (
                <tr key={r.id}>
                  <td><b>{fmtDateTime(r.openedAt)}</b><div className="faint" style={{ fontSize: 12 }}>{r.openedBy}</div></td>
                  <td>{r.status === 'open' ? <Badge tone="ok" dot>En cours</Badge> : <><span className="muted">{fmtDateTime(r.closedAt!)}</span><div className="faint" style={{ fontSize: 12 }}>{r.closedBy}</div></>}</td>
                  <td className="r tnum">{fmtAr(r.openingFloat)}</td>
                  <td className="r tnum">{fmtAr(r.totalCollected)}</td>
                  <td className="r tnum">{r.expectedCash != null ? fmtAr(r.expectedCash) : '—'}</td>
                  <td className="r tnum">{r.countedCash != null ? fmtAr(r.countedCash) : '—'}</td>
                  <td>{r.difference != null ? <DiffBadge d={r.difference} /> : '—'}{r.closingNote && <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>{r.closingNote}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={20} offset={offset} onChange={setOffset} /></div>
    </div>
  );
}
