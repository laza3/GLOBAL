import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Crown, Dices, HandCoins, ListOrdered, Play, Plus, Swords, Trash2, Trophy, UserPlus } from 'lucide-react';
import clsx from 'clsx';
import { api } from '@/api/client';
import type { TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, NumberInput, Segmented, Select, Skeleton, Tabs, Textarea } from '@/components/ui';
import { CustomerPicker, emptyPicker, type PickerValue } from '@/components/CustomerPicker';
import { PaymentDialog } from '@/components/PaymentDialog';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDate, localToMs, msToLocal, todayYmd } from '@/lib/format';
import '@/styles/tournaments.css';

interface T { id: number; name: string; startsAt: number; gameType: string; rules: string | null; entryFee: number; prizeInfo: string | null; format: 'single_elim' | 'round_robin'; maxPlayers: number | null; status: 'registration' | 'in_progress' | 'finished' | 'cancelled'; playersCount: number; winner: { id: number; name: string } | null }
interface P { id: number; name: string; phone: string | null; seed: number | null; status: string; finalRank: number | null; invoice: { id: number; number: string; status: string; paid: number; total: number } | null }
interface M { id: number; round: number; position: number; roundName: string; playerA: { id: number; name: string } | null; playerB: { id: number; name: string } | null; scoreA: number | null; scoreB: number | null; winnerId: number | null; status: string; tableId: number | null; tableName: string | null }
interface Detail { tournament: T; rounds: number; players: P[]; matches: M[]; standings: { playerId: number; name: string; played: number; wins: number; losses: number; diff: number }[] | null }

const ST = { registration: { label: 'Inscriptions ouvertes', tone: 'info' }, in_progress: { label: 'En cours', tone: 'brand' }, finished: { label: 'Terminé', tone: 'ok' }, cancelled: { label: 'Annulé', tone: 'bad' } } as const;

export default function TournamentsPage() {
  const { can } = useAuth();
  const [sel, setSel] = useState<number | null>(null);
  const [create, setCreate] = useState(false);
  const list = useQuery({ queryKey: ['tournaments', 'list'], queryFn: () => api.get<{ tournaments: T[] }>('/tournaments') });
  if (sel != null) return <TournamentDetail id={sel} onBack={() => setSel(null)} />;
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Tournois</h1><p>Inscriptions (frais encaissés en caisse), tableau adapté au nombre de joueurs, résultats et classement.</p></div>
        {can('tournaments.manage') && <Button variant="primary" onClick={() => setCreate(true)}><Plus size={16} /> Nouveau tournoi</Button>}
      </div>
      {list.isLoading ? <div className="tn-grid">{[0, 1, 2].map((i) => <Skeleton key={i} h={150} r={22} />)}</div> : !list.data?.tournaments.length ? (
        <div className="card"><Empty icon={<Trophy size={26} />} title="Aucun tournoi">{can('tournaments.manage') ? 'Créez votre premier tournoi : nom, date, règles et frais d’inscription.' : 'Aucun tournoi n’est programmé.'}</Empty></div>
      ) : (
        <div className="tn-grid">
          {list.data.tournaments.map((t) => (
            <button key={t.id} className={clsx('tn-card', t.status === 'in_progress' && 'live')} onClick={() => setSel(t.id)}>
              <div className="row between"><Badge tone={ST[t.status].tone} dot>{ST[t.status].label}</Badge><span className="faint" style={{ fontSize: 12.5 }}>{fmtDate(t.startsAt)}</span></div>
              <div className="tn-title">{t.name}</div>
              <div className="muted" style={{ fontSize: 13.5 }}>{t.gameType} · {t.format === 'single_elim' ? 'Élimination directe' : 'Championnat'}</div>
              <div className="row gap-8 wrap"><Badge>{t.playersCount}{t.maxPlayers ? `/${t.maxPlayers}` : ''} joueurs</Badge><Badge>{t.entryFee ? `Inscription ${fmtAr(t.entryFee)}` : 'Gratuit'}</Badge></div>
              {t.winner && <div className="row gap-8" style={{ color: 'var(--brand-text)', fontWeight: 700 }}><Crown size={16} /> {t.winner.name}</div>}
            </button>
          ))}
        </div>
      )}
      {create && <TournamentModal onClose={() => setCreate(false)} onCreated={(id) => { setCreate(false); setSel(id); }} />}
    </div>
  );
}

function TournamentModal({ t, onClose, onCreated }: { t?: T; onClose: () => void; onCreated?: (id: number) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const init = t ? msToLocal(t.startsAt) : { date: todayYmd(), time: '18:00' };
  const [f, setF] = useState({ name: t?.name ?? '', date: init.date, time: init.time, gameType: t?.gameType ?? '8-ball', rules: t?.rules ?? '', prizeInfo: t?.prizeInfo ?? '', format: t?.format ?? ('single_elim' as T['format']) });
  const [fee, setFee] = useState<number | null>(t?.entryFee ?? 0);
  const [max, setMax] = useState<number | null>(t?.maxPlayers ?? null);
  const locked = !!t && t.status !== 'registration';
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name.trim(), startsAt: localToMs(f.date, f.time), gameType: f.gameType.trim() || '8-ball', rules: f.rules.trim() || null, prizeInfo: f.prizeInfo.trim() || null, entryFee: fee ?? 0, format: f.format, maxPlayers: max };
      return t ? api.put(`/tournaments/${t.id}`, body) : api.post<{ id: number }>('/tournaments', body);
    },
    onSuccess: (r) => { toast.success(t ? 'Tournoi modifié' : 'Tournoi créé'); void qc.invalidateQueries(); if (!t) onCreated?.((r as { id: number }).id); else onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="wide" title={t ? 'Modifier le tournoi' : 'Nouveau tournoi'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <Field label="Nom du tournoi"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ex. Open TF POOL" autoFocus /></Field>
        <div className="form-grid">
          <Field label="Date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} disabled={locked} /></Field>
          <Field label="Heure"><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} disabled={locked} /></Field>
          <Field label="Discipline"><Input value={f.gameType} onChange={(e) => setF({ ...f, gameType: e.target.value })} placeholder="8-ball, 9-ball, snooker…" disabled={locked} /></Field>
          <Field label="Frais d’inscription"><NumberInput value={fee} onChange={setFee} suffix="Ar" disabled={locked} /></Field>
          <Field label="Nombre maximum de joueurs" hint="Laisser vide = illimité."><NumberInput value={max} onChange={setMax} min={2} max={128} disabled={locked} /></Field>
        </div>
        <Field label="Format"><Segmented value={f.format} onChange={(v) => setF({ ...f, format: v })} options={[{ value: 'single_elim', label: 'Élimination directe' }, { value: 'round_robin', label: 'Championnat (tous contre tous)' }]} /></Field>
        <Field label="Règles"><Textarea value={f.rules} onChange={(e) => setF({ ...f, rules: e.target.value })} rows={3} placeholder="ex. 8-ball, matchs en 3 manches, casse alternée…" /></Field>
        <Field label="Lots / récompenses"><Input value={f.prizeInfo} onChange={(e) => setF({ ...f, prizeInfo: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function TournamentDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'inscriptions' | 'tableau' | 'classement'>('inscriptions');
  const [edit, setEdit] = useState(false);
  const [draw, setDraw] = useState<'random' | 'registration'>('random');
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState('');
  const q = useQuery({ queryKey: ['tournaments', 'detail', id], queryFn: () => api.get<Detail>(`/tournaments/${id}`) });
  const d = q.data;
  const start = useMutation({ mutationFn: () => api.post(`/tournaments/${id}/start`, { draw }), onSuccess: () => { toast.success('Tournoi lancé', 'Le tableau a été généré.'); setTab('tableau'); void qc.invalidateQueries({ queryKey: ['tournaments'] }); }, onError: (e) => toast.fail(e, 'Lancement impossible') });
  const doCancel = useMutation({ mutationFn: () => api.post(`/tournaments/${id}/cancel`, { reason: reason.trim() }), onSuccess: () => { toast.success('Tournoi annulé'); setCancel(false); void qc.invalidateQueries(); }, onError: (e) => toast.fail(e) });
  const canManage = can('tournaments.manage');
  if (!d) return <Skeleton h={300} r={22} />;
  const t = d.tournament;
  const started = t.status !== 'registration';
  const active = d.players.filter((p) => p.status === 'registered');
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <Button variant="ghost" size="sm" onClick={onBack} style={{ marginLeft: -10, marginBottom: 6 }}><ArrowLeft size={15} /> Tous les tournois</Button>
          <h1>{t.name}</h1>
          <p>{fmtDate(t.startsAt)} · {t.gameType} · {t.format === 'single_elim' ? 'Élimination directe' : 'Championnat'} · {t.entryFee ? `inscription ${fmtAr(t.entryFee)}` : 'gratuit'}</p>
        </div>
        <div className="row gap-8 wrap"><Badge tone={ST[t.status].tone} dot>{ST[t.status].label}</Badge>{canManage && <Button variant="outline" size="sm" onClick={() => setEdit(true)}>Modifier</Button>}</div>
      </div>
      {(t.rules || t.prizeInfo) && <div className="card card-pad muted" style={{ fontSize: 14 }}>{t.rules && <div><b style={{ color: 'var(--text)' }}>Règles :</b> {t.rules}</div>}{t.prizeInfo && <div><b style={{ color: 'var(--text)' }}>Lots :</b> {t.prizeInfo}</div>}</div>}
      {t.winner && <div className="winner-banner"><div className="crown"><Crown size={26} /></div><div><div className="eyebrow">Vainqueur</div><div style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.02em' }}>{t.winner.name}</div></div></div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'inscriptions', label: `Inscriptions (${active.length})` }, { value: 'tableau', label: t.format === 'single_elim' ? 'Tableau' : 'Rencontres' }, { value: 'classement', label: 'Classement' }]} />

      {tab === 'inscriptions' && (
        <>
          {!started && canManage && (
            <div className="card card-pad col" style={{ gap: 12 }}>
              <div className="row between wrap" style={{ gap: 12 }}>
                <div><div className="card-title">Lancer le tournoi</div><div className="card-sub">{active.length < 2 ? 'Au moins 2 joueurs inscrits sont nécessaires.' : `${active.length} joueurs : le tableau est généré automatiquement.`}</div></div>
                <div className="row gap-8 wrap">
                  {t.format === 'single_elim' && <Segmented value={draw} onChange={setDraw} options={[{ value: 'random', label: <><Dices size={14} style={{ verticalAlign: -2 }} /> Tirage au sort</> }, { value: 'registration', label: 'Ordre d’inscription' }]} />}
                  <Button variant="primary" disabled={active.length < 2} loading={start.isPending} onClick={() => start.mutate()}><Play size={16} fill="currentColor" /> Lancer</Button>
                </div>
              </div>
            </div>
          )}
          <PlayersCard d={d} canManage={canManage} started={started} />
          {canManage && (t.status === 'registration' || t.status === 'in_progress') && <div><Button variant="ghost" style={{ color: 'var(--bad)' }} onClick={() => setCancel(true)}>Annuler le tournoi</Button></div>}
        </>
      )}
      {tab === 'tableau' && (started ? (t.format === 'single_elim' ? <Bracket d={d} canManage={canManage} /> : <RoundRobinMatches d={d} canManage={canManage} />) : <div className="card"><Empty icon={<Swords size={24} />} title="Le tableau sera généré au lancement">Inscrivez les joueurs puis lancez le tournoi.</Empty></div>)}
      {tab === 'classement' && <Ranking d={d} />}
      {edit && <TournamentModal t={t} onClose={() => setEdit(false)} />}
      <Modal open={cancel} onClose={() => setCancel(false)} size="narrow" title="Annuler le tournoi" subtitle="Les factures d’inscription non encaissées sont annulées." footer={<><Button variant="ghost" onClick={() => setCancel(false)}>Retour</Button><Button variant="danger" loading={doCancel.isPending} disabled={reason.trim().length < 3} onClick={() => doCancel.mutate()}>Annuler le tournoi</Button></>}>
        <Field label="Motif (obligatoire)"><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
      </Modal>
    </div>
  );
}

function PlayersCard({ d, canManage, started }: { d: Detail; canManage: boolean; started: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [picker, setPicker] = useState<PickerValue>(emptyPicker);
  const [pay, setPay] = useState<number | null>(null);
  const t = d.tournament;
  const add = useMutation({
    mutationFn: () => api.post(`/tournaments/${t.id}/players`, { customerId: picker.customer?.id ?? null, name: (picker.customer?.name ?? picker.freeName).trim(), phone: picker.customer?.phone ?? null }),
    onSuccess: () => { toast.success('Joueur inscrit', t.entryFee ? `Frais de ${fmtAr(t.entryFee)} à encaisser en caisse.` : undefined); setPicker(emptyPicker); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Inscription refusée'),
  });
  const del = useMutation({ mutationFn: (pid: number) => api.del(`/tournaments/${t.id}/players/${pid}`), onSuccess: () => { toast.success('Joueur retiré'); void qc.invalidateQueries(); }, onError: (e) => toast.fail(e) });
  const players = d.players.filter((p) => p.status === 'registered');
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Joueurs inscrits</div><div className="card-sub">{players.length}{t.maxPlayers ? ` / ${t.maxPlayers}` : ''} · {t.entryFee ? `frais ${fmtAr(t.entryFee)} par joueur` : 'inscription gratuite'}</div></div></div>
      <div className="card-body">
        {canManage && !started && (
          <div className="row" style={{ gap: 10, marginBottom: 14, alignItems: 'flex-start' }}>
            <div className="grow"><CustomerPicker value={picker} onChange={setPicker} placeholder="Ajouter un joueur (client ou nom)…" /></div>
            <Button variant="primary" loading={add.isPending} disabled={!(picker.customer || picker.freeName)} onClick={() => add.mutate()}><UserPlus size={16} /> Inscrire</Button>
          </div>
        )}
        {!players.length ? <div className="faint">Aucun joueur inscrit.</div> : players.map((p, i) => (
          <div key={p.id} className="tx-row">
            <div className="avatar">{p.seed ?? i + 1}</div>
            <div className="grow"><b>{p.name}</b>{p.phone && <div className="faint" style={{ fontSize: 12 }}>{p.phone}</div>}</div>
            {p.invoice && (p.invoice.status === 'paid' ? <Badge tone="ok">Frais payés</Badge> : <><Badge tone="warn">À payer {fmtAr(p.invoice.total - p.invoice.paid)}</Badge>{can('payments.create') && <Button size="sm" variant="ok" onClick={() => setPay(p.invoice!.id)}><HandCoins size={14} /> Encaisser</Button>}</>)}
            {canManage && !started && <Button size="sm" variant="ghost" icon aria-label={`Retirer ${p.name}`} onClick={() => del.mutate(p.id)}><Trash2 size={15} /></Button>}
          </div>
        ))}
      </div>
      <PaymentDialog invoiceId={pay} onClose={() => setPay(null)} />
    </div>
  );
}

function MatchCard({ m, onOpen }: { m: M; onOpen?: (m: M) => void }) {
  const p = (pl: M['playerA'], score: number | null) => (
    <div className={clsx('br-p', m.status === 'done' && (m.winnerId === pl?.id ? 'win' : 'lose'), !pl && 'empty')}>
      <span className="ellipsis">{pl?.name ?? (m.status === 'bye' ? 'Exempt' : 'À déterminer')}</span><span className="sc">{score ?? ''}</span>
    </div>
  );
  const body = <>{p(m.playerA, m.scoreA)}{p(m.playerB, m.scoreB)}{(m.tableName || m.status === 'ready') && <div className="br-meta">{m.tableName ?? 'À jouer'}</div>}</>;
  const clickable = onOpen && m.status !== 'bye' && m.playerA && m.playerB;
  return clickable ? <button className={clsx('br-match', m.status)} onClick={() => onOpen(m)}>{body}</button> : <div className={clsx('br-match', m.status)}>{body}</div>;
}

function Bracket({ d, canManage }: { d: Detail; canManage: boolean }) {
  const [open, setOpen] = useState<M | null>(null);
  const rounds = Array.from({ length: d.rounds }, (_, i) => i + 1);
  return (
    <div className="card card-pad">
      <div className="br-wrap">
        {rounds.map((r) => (
          <div key={r} className="br-col">
            <div className="br-title">{d.matches.find((m) => m.round === r)?.roundName}</div>
            {d.matches.filter((m) => m.round === r).map((m) => <MatchCard key={m.id} m={m} onOpen={canManage ? setOpen : undefined} />)}
          </div>
        ))}
      </div>
      <div className="faint" style={{ fontSize: 12 }}>{canManage ? 'Touchez un match prêt pour saisir le résultat.' : ''}</div>
      {open && <ResultModal tid={d.tournament.id} m={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RoundRobinMatches({ d, canManage }: { d: Detail; canManage: boolean }) {
  const [open, setOpen] = useState<M | null>(null);
  return (
    <div className="col" style={{ gap: 14 }}>
      {Array.from({ length: d.rounds }, (_, i) => i + 1).map((r) => (
        <div key={r} className="card card-pad"><div className="eyebrow" style={{ marginBottom: 10 }}>Journée {r}</div><div className="grid grid-3">{d.matches.filter((m) => m.round === r).map((m) => <MatchCard key={m.id} m={m} onOpen={canManage ? setOpen : undefined} />)}</div></div>
      ))}
      {open && <ResultModal tid={d.tournament.id} m={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ResultModal({ tid, m, onClose }: { tid: number; m: M; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const tables = useQuery({ queryKey: ['tables'], queryFn: () => api.get<{ tables: TableDto[] }>('/tables'), staleTime: 30_000 });
  const [a, setA] = useState<number | null>(m.scoreA);
  const [b, setB] = useState<number | null>(m.scoreB);
  const [table, setTable] = useState<number | ''>(m.tableId ?? '');
  const save = useMutation({
    mutationFn: async () => {
      if ((table || null) !== m.tableId) await api.post(`/tournaments/${tid}/matches/${m.id}/table`, { tableId: table || null });
      if (a != null && b != null) await api.post(`/tournaments/${tid}/matches/${m.id}/result`, { scoreA: a, scoreB: b });
    },
    onSuccess: () => { toast.success('Résultat enregistré'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Résultat refusé'),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={m.roundName} subtitle={m.status === 'done' ? 'Correction du résultat' : 'Saisir le résultat'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={a == null || b == null || a === b} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <div className="form-grid">
          <Field label={m.playerA?.name ?? 'Joueur A'}><NumberInput value={a} onChange={setA} autoFocus className="input-lg" /></Field>
          <Field label={m.playerB?.name ?? 'Joueur B'}><NumberInput value={b} onChange={setB} className="input-lg" /></Field>
        </div>
        {a != null && b != null && a === b && <Notice tone="warn">Un match doit avoir un vainqueur : les scores ne peuvent pas être égaux.</Notice>}
        <Field label="Table de billard (facultatif)"><Select value={table} onChange={(e) => setTable(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{(tables.data?.tables ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
      </div>
    </Modal>
  );
}

function Ranking({ d }: { d: Detail }) {
  const t = d.tournament;
  if (t.format === 'round_robin' && d.standings) {
    return (
      <div className="card">
        <div className="table-wrap"><table className="data"><thead><tr><th>#</th><th>Joueur</th><th className="r">Joués</th><th className="r">Victoires</th><th className="r">Défaites</th><th className="r">Différence</th></tr></thead>
          <tbody>{d.standings.map((s, i) => <tr key={s.playerId}><td><div className={clsx('rank-n', i < 3 && `r${i + 1}`)} style={{ width: 30, height: 30, fontSize: 13 }}>{i + 1}</div></td><td><b>{s.name}</b></td><td className="r tnum">{s.played}</td><td className="r tnum"><b>{s.wins}</b></td><td className="r tnum">{s.losses}</td><td className="r tnum">{s.diff > 0 ? '+' : ''}{s.diff}</td></tr>)}</tbody></table></div>
        <div className="card-body faint" style={{ fontSize: 12.5 }}>Classement : victoires, puis différence de points.</div>
      </div>
    );
  }
  const ranked = d.players.filter((p) => p.status === 'registered' && p.finalRank != null).sort((a, b) => (a.finalRank ?? 99) - (b.finalRank ?? 99));
  return (
    <div className="card card-pad">
      {!ranked.length ? <Empty icon={<ListOrdered size={24} />} title="Classement en cours">Il se construit au fil des matchs éliminatoires.</Empty> : ranked.map((p) => (
        <div key={p.id} className="rank-row"><div className={clsx('rank-n', p.finalRank! <= 3 && `r${p.finalRank}`)}>{p.finalRank}</div><div className="grow"><b>{p.name}</b></div>{p.finalRank === 1 && <Badge tone="brand"><Crown size={12} /> Vainqueur</Badge>}</div>
      ))}
    </div>
  );
}
