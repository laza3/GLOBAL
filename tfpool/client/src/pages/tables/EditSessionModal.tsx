import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { api } from '@/api/client';
import type { SessionDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Button, Field, Input, Modal, Segmented } from '@/components/ui';
import { CustomerPicker, emptyPicker, type PickerValue } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { PlayersEditor, Stepper } from './StartModal';

export function EditSessionModal({ session, open, onClose }: { session: SessionDto; open: boolean; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [picker, setPicker] = useState<PickerValue>(emptyPicker);
  const [players, setPlayers] = useState<{ customerId: number | null; name: string }[]>([]);
  const [count, setCount] = useState(2);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'hourly' | 'block'>(session.billingMode ?? 'hourly');
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicker(session.customerId ? { customer: { id: session.customerId, name: session.customerName ?? '', phone: null, email: null, notes: null, loyaltyPoints: 0 }, freeName: '' } : { customer: null, freeName: session.customerName ?? '' });
    setPlayers(session.players.map((p) => ({ customerId: p.customerId, name: p.name })));
    setCount(session.playersCount);
    setNote(session.note ?? '');
    setMode(session.billingMode ?? 'hourly');
    setCancelling(false);
    setCancelReason('');
  }, [open, session]);

  const save = useMutation({
    mutationFn: () => api.patch(`/sessions/${session.id}`, { ...(session.billingMode && mode !== session.billingMode ? { billingMode: mode } : {}), customerId: picker.customer?.id ?? null, customerName: picker.customer ? undefined : picker.freeName || null, playersCount: Math.max(count, players.length, 1), players, note: note.trim() || null }),
    onSuccess: () => { toast.success('Session mise à jour'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  const cancel = useMutation({
    mutationFn: () => api.post(`/sessions/${session.id}/cancel`, { reason: cancelReason.trim() }),
    onSuccess: () => { toast.success('Session annulée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });

  return (
    <Modal open={open} onClose={onClose} title="Client et joueurs" subtitle={session.tableName ?? undefined}
      footer={<><Button variant="ghost" onClick={onClose}>Fermer</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 16 }}>
        {session.billingMode && (
          <Field label="Facturation" hint={mode === 'block' ? 'Demi-heures achetées : chaque demi-heure entamée est facturée au prix de la demi-heure.' : 'Heure non définie : tarif de l’heure au temps joué. Changez ici si le client a prolongé.'}>
            <Segmented value={mode} onChange={setMode} block options={[{ value: 'hourly', label: 'Heure non définie' }, { value: 'block', label: '30 minutes' }]} />
          </Field>
        )}
        <Field label="Client (payeur)"><CustomerPicker value={picker} onChange={setPicker} /></Field>
        <div className="row between"><span className="label">Nombre de joueurs</span><Stepper value={Math.max(count, players.length || 1)} onChange={setCount} /></div>
        <Field label="Joueurs nommés"><PlayersEditor players={players} onChange={setPlayers} /></Field>
        <Field label="Remarque"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {can('sessions.cancel') && (
          <div className="card" style={{ background: 'var(--surface-2)', padding: 14 }}>
            {!cancelling ? (
              <Button variant="danger" size="sm" onClick={() => setCancelling(true)}><Ban size={15} /> Annuler cette session (erreur de démarrage)</Button>
            ) : (
              <div className="col" style={{ gap: 10 }}>
                <span className="muted" style={{ fontSize: 13 }}>La session sera annulée sans facture. Un motif est obligatoire et sera tracé.</span>
                <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Motif (ex. démarrée sur la mauvaise table)" />
                <div className="row"><Button variant="danger" size="sm" loading={cancel.isPending} disabled={cancelReason.trim().length < 3} onClick={() => cancel.mutate()}>Confirmer l’annulation</Button><Button variant="ghost" size="sm" onClick={() => setCancelling(false)}>Retour</Button></div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
