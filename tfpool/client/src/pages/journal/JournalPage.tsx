import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ScrollText, Search } from 'lucide-react';
import { api, qs } from '@/api/client';
import type { Paged } from '@/api/types';
import { Badge, Empty, Input, Modal, Select, Skeleton, Tabs } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { fmtDateTime, localToMs, todayYmd } from '@/lib/format';
import { addDays } from '@shared/time';
import '@/styles/tables.css';

interface Entry { id: number; at: number; userId: number | null; username: string | null; action: string; entityType: string | null; entityId: string | null; summary: string; detail: unknown }
interface Login { id: number; at: number; username: string | null; event: string; success: boolean; ip: string | null; userAgent: string | null; detail: string | null }

const CATEGORIES: [string, string][] = [
  ['', 'Toutes les actions'], ['auth.', 'Connexions / déconnexions'], ['session.', 'Sessions de billard'], ['payment.', 'Paiements & remboursements'], ['cash.', 'Caisse'], ['invoice.', 'Factures & remises'],
  ['order.', 'Commandes'], ['stock.', 'Stock'], ['catalog.', 'Catalogue & prix'], ['tariff.', 'Tarifs'], ['settings.', 'Paramètres'], ['user.', 'Comptes employés'], ['role.', 'Rôles & permissions'],
  ['reservation.', 'Réservations'], ['customer.', 'Clients'], ['loyalty.', 'Fidélité'], ['tournament.', 'Tournois'], ['expense.', 'Dépenses'], ['backup.', 'Sauvegardes'],
];

const tone = (a: string): 'ok' | 'warn' | 'bad' | 'info' | 'brand' | undefined =>
  /void|cancel|refund|deactivate|delete|failed/.test(a) ? 'bad' : /^payment|^cash|^invoice/.test(a) ? 'ok' : /^settings|^tariff|^role|^user|^catalog/.test(a) ? 'warn' : /^session|^order|^reservation/.test(a) ? 'brand' : 'info';

export default function JournalPage() {
  const [tab, setTab] = useState<'journal' | 'connexions'>('journal');
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}><div><h1>Journal d’activité</h1><p>Qui a fait quoi, et quand. Les opérations sensibles (paiements, annulations, tarifs, stock, paramètres) sont toujours tracées.</p></div></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'journal', label: 'Actions' }, { value: 'connexions', label: 'Connexions' }]} />
      {tab === 'journal' ? <ActivityTab /> : <LoginsTab />}
    </div>
  );
}

function ActivityTab() {
  const [action, setAction] = useState('');
  const [from, setFrom] = useState(addDays(todayYmd(), -7));
  const [to, setTo] = useState(todayYmd());
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<Entry | null>(null);
  const qd = useDebounced(text.trim());
  const q = useQuery({
    queryKey: ['activity', 'list', action, from, to, qd, offset],
    queryFn: () => api.get<Paged<Entry>>(`/activity${qs({ action, q: qd, from: from ? localToMs(from, '00:00') : undefined, to: to ? localToMs(addDays(to, 1), '00:00') : undefined, limit: 40, offset })}`),
    placeholderData: (p) => p,
  });
  const r = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <div className="input-with-icon" style={{ flex: '1 1 200px' }}><Search size={16} /><Input value={text} onChange={(e) => r(setText)(e.target.value)} placeholder="Rechercher (employé, mot-clé…)" /></div>
          <Select value={action} onChange={(e) => r(setAction)(e.target.value)}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <Input type="date" value={from} onChange={(e) => r(setFrom)(e.target.value)} aria-label="Du" />
          <Input type="date" value={to} onChange={(e) => r(setTo)(e.target.value)} aria-label="Au" />
        </div>
      </div>
      {q.isLoading ? <div className="card-body"><Skeleton h={240} /></div> : !q.data?.items.length ? <Empty icon={<ScrollText size={24} />} title="Aucune entrée">Aucune activité ne correspond à ces critères.</Empty> : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Date et heure</th><th>Employé</th><th>Action</th><th>Détail</th></tr></thead>
            <tbody>
              {q.data.items.map((e) => (
                <tr key={e.id} className="clickable" onClick={() => setOpen(e)}>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(e.at)}</td>
                  <td><b>{e.username ?? 'Système'}</b></td>
                  <td><Badge tone={tone(e.action)}>{e.action}</Badge></td>
                  <td>{e.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={q.data?.total ?? 0} limit={40} offset={offset} onChange={setOffset} /></div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.action ?? ''} subtitle={open ? `${fmtDateTime(open.at)} · ${open.username ?? 'Système'}` : undefined}>
        {open && <div className="col" style={{ gap: 12 }}><div>{open.summary}</div>{open.entityType && <div className="faint" style={{ fontSize: 12.5 }}>Élément : {open.entityType} #{open.entityId}</div>}{open.detail != null && <pre style={{ margin: 0, padding: 14, borderRadius: 12, background: 'var(--surface-2)', fontSize: 12.5, overflow: 'auto', maxHeight: 280 }}>{JSON.stringify(open.detail, null, 2)}</pre>}</div>}
      </Modal>
    </div>
  );
}

function LoginsTab() {
  const [offset, setOffset] = useState(0);
  const q = useQuery({ queryKey: ['activity', 'logins', offset], queryFn: () => api.get<Paged<Login>>(`/activity/logins${qs({ limit: 40, offset })}`), placeholderData: (p) => p });
  const label: Record<string, string> = { login: 'Connexion', logout: 'Déconnexion', failed: 'Échec', locked: 'Compte verrouillé', expired: 'Session expirée' };
  return (
    <div className="card">
      {q.isLoading ? <div className="card-body"><Skeleton h={240} /></div> : !q.data?.items.length ? <Empty icon={<ScrollText size={24} />} title="Aucune connexion enregistrée" /> : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Date et heure</th><th>Compte</th><th>Événement</th><th>Appareil / adresse</th></tr></thead>
            <tbody>
              {q.data.items.map((l) => (
                <tr key={l.id}>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(l.at)}</td>
                  <td><b>{l.username ?? '—'}</b></td>
                  <td><Badge tone={l.success ? 'ok' : 'bad'} dot>{label[l.event] ?? l.event}</Badge>{l.detail && <span className="faint" style={{ fontSize: 12, marginLeft: 8 }}>{l.detail}</span>}</td>
                  <td className="faint" style={{ fontSize: 12.5 }}>{l.ip}{l.userAgent ? ` · ${l.userAgent.replace(/\(.*?\)/g, '').slice(0, 50)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={q.data?.total ?? 0} limit={40} offset={offset} onChange={setOffset} /></div>
    </div>
  );
}
