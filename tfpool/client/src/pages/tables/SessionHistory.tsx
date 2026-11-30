import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History, Search } from 'lucide-react';
import { formatDuration } from '@shared/time';
import { api, qs } from '@/api/client';
import type { Paged, SessionDto, TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Input, Modal, Select, Skeleton } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { fmtAr, fmtDateTime, fmtTime, todayYmd } from '@/lib/format';
import { elapsedFromDto } from './util';

type Row = SessionDto & { invoice: { id: number; number: string; status: 'open' | 'paid' | 'void'; total: number; paid_amount: number } | null };
const LIMIT = 25;

export function SessionHistory({ onPay }: { onPay: (invoiceId: number) => void }) {
  const [status, setStatus] = useState('');
  const [tableId, setTableId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<number | null>(null);
  const q = useDebounced(text.trim());
  const tables = useQuery({ queryKey: ['tables'], queryFn: () => api.get<{ tables: TableDto[] }>('/tables'), staleTime: 30_000 });
  const list = useQuery({
    queryKey: ['sessions', 'history', status, tableId, from, to, q, offset],
    queryFn: () => api.get<Paged<Row>>(`/sessions${qs({ status: status || undefined, tableId, from, to, q, limit: LIMIT, offset })}`),
    placeholderData: (p) => p,
  });
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };

  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <div className="input-with-icon" style={{ flex: '1 1 200px' }}><Search size={16} /><Input value={text} onChange={(e) => reset(setText)(e.target.value)} placeholder="Client ou joueur…" /></div>
          <Select value={status} onChange={(e) => reset(setStatus)(e.target.value)}><option value="">Tous les statuts</option><option value="ended">Terminées</option><option value="cancelled">Annulées</option><option value="active">En cours</option><option value="paused">En pause</option></Select>
          <Select value={tableId} onChange={(e) => reset(setTableId)(e.target.value)}><option value="">Toutes les tables</option>{(tables.data?.tables ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
          <Input type="date" value={from} max={todayYmd()} onChange={(e) => reset(setFrom)(e.target.value)} aria-label="Du" />
          <Input type="date" value={to} max={todayYmd()} onChange={(e) => reset(setTo)(e.target.value)} aria-label="Au" />
        </div>
      </div>
      {list.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !list.data?.items.length ? (
        <Empty icon={<History size={24} />} title="Aucune session">Aucune session ne correspond à ces critères.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Table</th><th>Client</th><th>Début</th><th>Durée</th><th className="r">Montant</th><th>Facture</th></tr></thead>
            <tbody>
              {list.data.items.map((s) => (
                <tr key={s.id} className="clickable" onClick={() => setDetail(s.id)}>
                  <td><b>{s.tableName}</b></td>
                  <td>{s.customerName ?? <span className="faint">Client de passage</span>}</td>
                  <td className="muted">{fmtDateTime(s.startedAt)}</td>
                  <td className="tnum">{formatDuration(elapsedFromDto(s))}</td>
                  <td className="r tnum"><b>{s.status === 'cancelled' ? '—' : fmtAr(s.amount)}</b></td>
                  <td>
                    {s.status === 'cancelled' ? <Badge tone="bad">Annulée</Badge> : s.status === 'active' || s.status === 'paused' ? <Badge tone="brand" dot>{s.status === 'paused' ? 'En pause' : 'En cours'}</Badge>
                      : s.needsReview ? <Badge tone="warn">À valider</Badge>
                      : s.invoice ? <Badge tone={s.invoice.status === 'paid' ? 'ok' : 'warn'}>{s.invoice.status === 'paid' ? 'Payée' : s.invoice.paid_amount > 0 ? 'Partielle' : 'À payer'}</Badge> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={LIMIT} offset={offset} onChange={setOffset} /></div>
      <SessionDetail id={detail} onClose={() => setDetail(null)} onPay={(id) => { setDetail(null); onPay(id); }} />
    </div>
  );
}

function SessionDetail({ id, onClose, onPay }: { id: number | null; onClose: () => void; onPay: (invoiceId: number) => void }) {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['sessions', 'detail', id], queryFn: () => api.get<{ session: SessionDto; events: { id: number; type: string; at: number; user: string | null; detail: Record<string, unknown> | null }[]; cancelReason: string | null; overrideReason: string | null }>(`/sessions/${id}`), enabled: id != null });
  const s = q.data?.session;
  const label: Record<string, string> = { start: 'Démarrage', pause: 'Pause', resume: 'Reprise', end: 'Fin de session', cancel: 'Annulation', override: 'Montant corrigé' };
  return (
    <Modal open={id != null} onClose={onClose} title={s ? `${s.tableName} — session n° ${s.id}` : 'Session'} subtitle={s?.customerName ?? undefined}
      footer={s?.invoiceId && can('payments.create') && s.status === 'ended' ? <Button variant="primary" onClick={() => onPay(s.invoiceId!)}>Ouvrir la facture / encaisser</Button> : undefined}>
      {!s ? <Skeleton h={160} /> : (
        <div className="col" style={{ gap: 14 }}>
          <div className="end-recap">
            <div className="row between"><span className="muted">Début</span><b>{fmtDateTime(s.startedAt)}</b></div>
            {s.endedAt && <div className="row between"><span className="muted">Fin</span><b>{fmtDateTime(s.endedAt)}</b></div>}
            <div className="row between"><span className="muted">Durée de jeu</span><b className="tnum">{formatDuration(elapsedFromDto(s))}</b></div>
            <div className="row between"><span className="muted">Tarif appliqué</span><span>{s.planName}</span></div>
            {s.computedAmount != null && <div className="row between"><span className="muted">Montant calculé</span><span className="tnum">{fmtAr(s.computedAmount)}</span></div>}
            {s.finalAmount != null && <div className="row between"><span className="muted">Montant facturé</span><b className="tnum">{fmtAr(s.finalAmount)}</b></div>}
            {s.priceOverridden && <div className="row between"><span className="muted">Correction</span><Badge tone="warn">{q.data?.overrideReason ?? 'montant modifié'}</Badge></div>}
            {s.players.length > 0 && <div className="row between"><span className="muted">Joueurs</span><span>{s.players.map((p) => p.name).join(', ')}</span></div>}
            {s.startedBy && <div className="row between"><span className="muted">Démarrée par</span><span>{s.startedBy}</span></div>}
            {s.endedBy && <div className="row between"><span className="muted">Terminée par</span><span>{s.endedBy}</span></div>}
            {q.data?.cancelReason && <div className="row between"><span className="muted">Motif d’annulation</span><span>{q.data.cancelReason}</span></div>}
          </div>
          <div className="timeline">
            {q.data!.events.map((e) => (
              <div key={e.id} className="tl-item"><i className="tl-dot" /><div><b>{label[e.type] ?? e.type}</b> <span className="faint">· {fmtTime(e.at)}{e.user ? ` · ${e.user}` : ''}</span></div></div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
