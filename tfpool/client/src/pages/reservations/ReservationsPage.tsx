import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChevronLeft, ChevronRight, Phone, Play, Plus, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import { addDays } from '@shared/time';
import { api, qs } from '@/api/client';
import type { TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, Segmented, Select, Skeleton } from '@/components/ui';
import { CustomerPicker, emptyPicker, useDebounced, type PickerValue } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { cap, fmtDateLong, fmtDateTime, fmtTime, fmtYmd, localToMs, msToLocal, todayYmd, ymdToMs } from '@/lib/format';
import { Stepper } from '../tables/StartModal';
import '@/styles/reservations.css';

interface Reservation {
  id: number; tableId: number; tableName?: string; customerId: number | null; customerName: string; phone: string | null; startAt: number; endAt: number; durationMin: number;
  players: number; comment: string | null; status: 'pending' | 'confirmed' | 'in_progress' | 'done' | 'cancelled'; sessionId: number | null; cancelReason: string | null; createdBy: string | null; openEnded: boolean;
}

/** Plage horaire d'une réservation, ou « heure non définie » (pas d'heure de fin). */
const span = (r: { startAt: number; endAt: number; openEnded?: boolean }) => (r.openEnded ? `${fmtTime(r.startAt)} (heure non définie)` : `${fmtTime(r.startAt)}–${fmtTime(r.endAt)}`);
const fmtDur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`);

const ST = { pending: { label: 'En attente', tone: 'warn' }, confirmed: { label: 'Confirmée', tone: 'info' }, in_progress: { label: 'En cours', tone: 'brand' }, done: { label: 'Terminée', tone: 'outline' }, cancelled: { label: 'Annulée', tone: 'bad' } } as const;
const PX_PER_HOUR = 84;

export default function ReservationsPage() {
  const { can } = useAuth();
  const [date, setDate] = useState(todayYmd());
  const [view, setView] = useState<'planning' | 'liste'>('planning');
  const [edit, setEdit] = useState<{ r?: Reservation; tableId?: number; time?: string } | null>(null);
  const tables = useQuery({ queryKey: ['tables'], queryFn: () => api.get<{ tables: TableDto[] }>('/tables'), staleTime: 30_000 });
  const day = useQuery({ queryKey: ['reservations', 'day', date], queryFn: () => api.get<{ items: Reservation[]; now: number }>(`/reservations${qs({ from: date, to: date })}`), enabled: view === 'planning' });
  const upcoming = useQuery({ queryKey: ['reservations', 'open'], queryFn: () => api.get<{ items: Reservation[] }>(`/reservations${qs({ status: 'open', from: todayYmd() })}`), enabled: view === 'liste' });

  const canManage = can('reservations.manage');
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Réservations</h1><p>Planning des tables : le serveur refuse tout chevauchement sur une même table.</p></div>
        <div className="row gap-8 wrap">
          <Segmented value={view} onChange={setView} options={[{ value: 'planning', label: 'Planning' }, { value: 'liste', label: 'À venir' }]} />
          {canManage && <Button variant="primary" onClick={() => setEdit({})}><Plus size={16} /> Réserver</Button>}
        </div>
      </div>

      {view === 'planning' ? (
        <>
          <div className="row between wrap" style={{ gap: 10 }}>
            <div className="row gap-8">
              <Button variant="outline" icon onClick={() => setDate(addDays(date, -1))} aria-label="Jour précédent"><ChevronLeft size={18} /></Button>
              <Button variant="outline" onClick={() => setDate(todayYmd())} disabled={date === todayYmd()}>Aujourd’hui</Button>
              <Button variant="outline" icon onClick={() => setDate(addDays(date, 1))} aria-label="Jour suivant"><ChevronRight size={18} /></Button>
            </div>
            <div className="row gap-8"><b style={{ fontSize: 17 }}>{cap(fmtDateLong(ymdToMs(date)))}</b><div style={{ width: 160 }}><Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></div></div>
          </div>
          {tables.isLoading || day.isLoading ? <Skeleton h={300} r={20} /> : (
            <Timeline date={date} tables={tables.data?.tables ?? []} items={day.data?.items ?? []} now={day.data?.now ?? Date.now()} onCreate={canManage ? (tableId, time) => setEdit({ tableId, time }) : undefined} onOpen={(r) => setEdit({ r })} />
          )}
          <div className="row gap-16 wrap" style={{ fontSize: 12.5 }}>
            {(['pending', 'confirmed', 'in_progress', 'done'] as const).map((s) => <span key={s} className="row gap-8"><i className={clsx('rv-key', s)} /> {ST[s].label}</span>)}
          </div>
        </>
      ) : (
        <div className="card">
          {upcoming.isLoading ? <div className="card-body"><Skeleton h={160} /></div> : !upcoming.data?.items.length ? <Empty icon={<CalendarClock size={24} />} title="Aucune réservation à venir">Les réservations en attente ou confirmées apparaîtront ici.</Empty> : (
            <div className="table-wrap">
              <table className="data responsive">
                <thead><tr><th>Créneau</th><th>Table</th><th>Client</th><th>Joueurs</th><th>Statut</th></tr></thead>
                <tbody>
                  {upcoming.data.items.map((r) => (
                    <tr key={r.id} className="clickable" onClick={() => setEdit({ r })}>
                      <td><b>{fmtDateTime(r.startAt)}</b><div className="faint" style={{ fontSize: 12 }}>{r.openEnded ? 'heure non définie' : `jusqu’à ${fmtTime(r.endAt)}`}</div></td>
                      <td>{r.tableName}</td>
                      <td><b>{r.customerName}</b>{r.phone && <div className="faint" style={{ fontSize: 12 }}>{r.phone}</div>}</td>
                      <td className="tnum">{r.players}</td>
                      <td><Badge tone={ST[r.status].tone} dot>{ST[r.status].label}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {edit && <ReservationModal init={edit} date={date} tables={tables.data?.tables ?? []} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Timeline({ date, tables, items, now, onCreate, onOpen }: { date: string; tables: TableDto[]; items: Reservation[]; now: number; onCreate?: (tableId: number, time: string) => void; onOpen: (r: Reservation) => void }) {
  const dayStart = localToMs(date, '00:00');
  const visible = items.filter((r) => r.status !== 'cancelled');
  const startH = Math.min(10, ...visible.map((r) => Math.floor((r.startAt - dayStart) / 3_600_000)).filter((h) => h >= 0));
  const endH = Math.max(24, ...visible.map((r) => Math.ceil((r.endAt - dayStart) / 3_600_000)));
  const hours = Array.from({ length: endH - startH }, (_, i) => startH + i);
  const width = hours.length * PX_PER_HOUR;
  const nowX = ((now - dayStart) / 3_600_000 - startH) * PX_PER_HOUR;
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="card rv-wrap">
      <div className="rv-scroll" ref={box}>
        <div className="rv-grid" style={{ width: width + 120 }}>
          <div className="rv-head"><div className="rv-corner" />{hours.map((h) => <div key={h} className="rv-hour" style={{ width: PX_PER_HOUR }}>{String(h % 24).padStart(2, '0')}h</div>)}</div>
          {tables.map((t) => (
            <div key={t.id} className="rv-row">
              <div className="rv-label">{t.name}</div>
              <div className="rv-lane" style={{ width }} onClick={(e) => {
                if (!onCreate || (e.target as HTMLElement).closest('.rv-item')) return;
                const x = e.nativeEvent.offsetX;
                const mins = Math.floor(((x / PX_PER_HOUR + startH) * 60) / 30) * 30;
                onCreate(t.id, `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`);
              }}>
                {hours.map((h) => <i key={h} className="rv-tick" style={{ left: (h - startH) * PX_PER_HOUR }} />)}
                {visible.filter((r) => r.tableId === t.id).map((r) => (
                  <button key={r.id} className={clsx('rv-item', r.status)} style={{ left: ((r.startAt - dayStart) / 3_600_000 - startH) * PX_PER_HOUR, width: Math.max(40, (r.durationMin / 60) * PX_PER_HOUR - 3) }} onClick={() => onOpen(r)} title={`${r.customerName} · ${span(r)}`}>
                    <b>{r.customerName}</b><span>{span(r)} · {r.players} j.</span>
                  </button>
                ))}
                {date === todayYmd() && nowX > 0 && nowX < width && <i className="rv-now" style={{ left: nowX }} />}
              </div>
            </div>
          ))}
        </div>
      </div>
      {onCreate && <div className="faint" style={{ fontSize: 12, padding: '8px 16px 12px' }}>Touchez un créneau libre pour réserver.</div>}
    </div>
  );
}

function ReservationModal({ init, date, tables, onClose }: { init: { r?: Reservation; tableId?: number; time?: string }; date: string; tables: TableDto[]; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const r = init.r;
  const loc = r ? msToLocal(r.startAt) : { date, time: init.time ?? '18:00' };
  const [picker, setPicker] = useState<PickerValue>(r ? (r.customerId ? { customer: { id: r.customerId, name: r.customerName, phone: r.phone, email: null, notes: null, loyaltyPoints: 0 }, freeName: '' } : { customer: null, freeName: r.customerName }) : emptyPicker);
  const [phone, setPhone] = useState(r?.phone ?? '');
  const [tableId, setTableId] = useState<number>(r?.tableId ?? init.tableId ?? tables[0]?.id ?? 0);
  const [d, setD] = useState(loc.date);
  const [time, setTime] = useState(loc.time);
  const [dur, setDur] = useState(r?.openEnded ? 60 : (r?.durationMin ?? 60));
  const [openEnded, setOpenEnded] = useState(r?.openEnded ?? false);
  const [players, setPlayers] = useState(r?.players ?? 2);
  const [comment, setComment] = useState(r?.comment ?? '');
  const [status, setStatus] = useState<'pending' | 'confirmed'>(r?.status === 'pending' ? 'pending' : 'confirmed');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const readOnly = !!r && !['pending', 'confirmed'].includes(r.status);
  const canManage = can('reservations.manage');

  const startAt = d && time ? localToMs(d, time) : 0;
  const slotMin = openEnded ? 120 : dur; // heure non définie : la table est gardée 2 h pour ce client
  const slot = useDebounced(`${tableId}|${startAt}|${slotMin}`, 300);
  const av = useQuery({
    queryKey: ['reservations', 'availability', slot, r?.id ?? 0],
    queryFn: () => api.get<{ free: boolean; conflicts: Reservation[]; sessionInProgress: boolean }>(`/reservations/availability${qs({ tableId, startAt, durationMin: slotMin, exceptId: r?.id ?? 0 })}`),
    enabled: !!tableId && startAt > 0 && !readOnly,
  });

  const name = picker.customer?.name ?? picker.freeName;
  const save = useMutation({
    mutationFn: () => {
      const body = { tableId, customerId: picker.customer?.id ?? null, customerName: name.trim(), phone: (phone || picker.customer?.phone || '').trim() || null, startAt, durationMin: slotMin, openEnded, players, comment: comment.trim() || null, status };
      return r ? api.put(`/reservations/${r.id}`, body) : api.post('/reservations', body);
    },
    onSuccess: () => { toast.success(r ? 'Réservation modifiée' : 'Réservation enregistrée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Réservation refusée'),
  });
  const setSt = useMutation({
    mutationFn: (v: { status: 'confirmed' | 'cancelled' | 'done'; reason?: string }) => api.post(`/reservations/${r!.id}/status`, v),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  const start = useMutation({
    mutationFn: () => api.post('/sessions/start', { tableId: r!.tableId, reservationId: r!.id, playersCount: r!.players }),
    onSuccess: () => { toast.success('Partie démarrée', r!.customerName); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Démarrage impossible'),
  });

  return (
    <Modal open onClose={onClose} size="wide" title={r ? `Réservation — ${r.customerName}` : 'Nouvelle réservation'} subtitle={r ? <Badge tone={ST[r.status].tone} dot>{ST[r.status].label}</Badge> : undefined}
      footer={
        <>
          {r && canManage && !readOnly && <Button variant="ghost" className="push-left" style={{ color: 'var(--bad)' }} onClick={() => setCancelling(true)}>Annuler la réservation</Button>}
          <Button variant="ghost" onClick={onClose}>Fermer</Button>
          {r && !readOnly && can('sessions.operate') && <Button variant="ok" onClick={() => start.mutate()} loading={start.isPending}><Play size={16} fill="currentColor" /> Démarrer la partie</Button>}
          {r?.status === 'pending' && canManage && <Button onClick={() => setSt.mutate({ status: 'confirmed' })}>Confirmer</Button>}
          {canManage && !readOnly && <Button variant="primary" loading={save.isPending} disabled={!name.trim() || !tableId || !startAt || av.data?.free === false} onClick={() => save.mutate()}>{r ? 'Enregistrer' : 'Réserver'}</Button>}
        </>
      }>
      <div className="col" style={{ gap: 16 }}>
        {r?.cancelReason && <Notice tone="bad">Annulée : {r.cancelReason}</Notice>}
        <Field label="Client"><CustomerPicker value={picker} onChange={setPicker} quickCreate={canManage && !readOnly} placeholder="Nom ou numéro…" /></Field>
        <div className="form-grid">
          <Field label="Téléphone"><div className="input-with-icon"><Phone size={16} /><Input value={phone || picker.customer?.phone || ''} onChange={(e) => setPhone(e.target.value)} inputMode="tel" disabled={readOnly} /></div></Field>
          <Field label="Table"><Select value={tableId} onChange={(e) => setTableId(Number(e.target.value))} disabled={readOnly}>{tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
          <Field label="Date"><Input type="date" value={d} onChange={(e) => setD(e.target.value)} disabled={readOnly} /></Field>
          <Field label="Heure de début"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} step={900} disabled={readOnly} /></Field>
        </div>
        <Field label="Durée prévue" hint={openEnded ? 'Le client paie le temps réellement joué. La table reste gardée 2 h pour lui.' : undefined}>
          <div className="chips">
            {[30, 60, 90, 120, 180].map((m) => <button key={m} className={clsx('chip', !openEnded && dur === m && 'active')} onClick={() => { setDur(m); setOpenEnded(false); }} disabled={readOnly}>{fmtDur(m)}</button>)}
            <button className={clsx('chip', openEnded && 'active')} onClick={() => setOpenEnded(true)} disabled={readOnly}>Heure non définie</button>
          </div>
        </Field>
        <div className="row between"><span className="label">Nombre de joueurs</span><Stepper value={players} onChange={setPlayers} max={20} /></div>
        <Field label="Commentaire"><Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="ex. anniversaire, tournoi amical…" disabled={readOnly} /></Field>
        {!readOnly && <Field label="Statut"><Segmented value={status} onChange={setStatus} options={[{ value: 'confirmed', label: 'Confirmée' }, { value: 'pending', label: 'En attente' }]} /></Field>}
        {!readOnly && av.data && !av.data.free && <Notice tone="bad" icon={<TriangleAlert size={18} />}><b>Créneau indisponible.</b> {av.data.conflicts.map((c) => `${tables.find((t) => t.id === c.tableId)?.name ?? 'Table'} réservée ${span(c)} (${c.customerName})`).join(' ; ')}</Notice>}
        {!readOnly && av.data?.free && av.data.sessionInProgress && <Notice tone="warn" icon={<TriangleAlert size={18} />}>Une partie est en cours sur cette table : vérifiez qu’elle sera terminée à l’heure prévue.</Notice>}
        {!readOnly && av.data?.free && !av.data.sessionInProgress && <Notice tone="ok">Créneau disponible.</Notice>}
      </div>
      <Modal open={cancelling} onClose={() => setCancelling(false)} size="narrow" title="Annuler la réservation" footer={<><Button variant="ghost" onClick={() => setCancelling(false)}>Retour</Button><Button variant="danger" loading={setSt.isPending} disabled={reason.trim().length < 3} onClick={() => setSt.mutate({ status: 'cancelled', reason: reason.trim() })}>Annuler la réservation</Button></>}>
        <Field label="Motif (obligatoire)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. client absent, demande du client…" autoFocus /></Field>
      </Modal>
    </Modal>
  );
}

void useMemo;
void fmtYmd;
