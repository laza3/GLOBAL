import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { computeSessionPrice } from '@shared/pricing';
import { formatDuration } from '@shared/time';
import { HandCoins, Pencil, Square, TriangleAlert } from 'lucide-react';
import { api } from '@/api/client';
import type { InvoiceDto, SessionDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Button, Field, Input, Modal, Notice, NumberInput } from '@/components/ui';
import { useToast } from '@/components/toast';
import { useNow } from '@/lib/useTick';
import { fmtAr } from '@/lib/format';
import { liveElapsed } from './TablesPage';

export function EndModal({ session, tableName, open, onClose, onPay }: { session: SessionDto; tableName: string; open: boolean; onClose: () => void; onPay: (invoiceId: number) => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const now = useNow();
  // Le montant est figé à l'ouverture de la fenêtre pour ne pas bouger sous le doigt de l'employé ; le serveur recalcule à la clôture.
  const [frozen, setFrozen] = useState<number>(now);
  const [override, setOverride] = useState(false);
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) { setFrozen(now); setOverride(false); setAmount(null); setReason(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const elapsed = liveElapsed(session, open ? frozen : now);
  const price = computeSessionPrice(session.pricing, elapsed);
  const canOverride = can('sessions.override_price');
  const mustSet = price.needsReview && canOverride; // au-delà de la grille : le responsable saisit le montant
  const showOverride = override || mustSet;

  const end = useMutation({
    mutationFn: (_pay: boolean) => api.post<{ invoice: InvoiceDto; needsReview: boolean }>(`/sessions/${session.id}/end`, showOverride && amount != null ? { finalAmount: amount, reason: reason.trim() || undefined } : {}),
    onSuccess: (r, pay) => {
      void qc.invalidateQueries();
      onClose();
      if (r.needsReview) toast.info(`${tableName} terminée`, 'Montant provisoire : un responsable doit le valider avant encaissement.');
      else toast.success(`${tableName} terminée`, `Facture ${r.invoice.number} · ${fmtAr(r.invoice.total)}`);
      if (pay && can('payments.create') && !r.needsReview) onPay(r.invoice.id);
    },
    onError: (e) => toast.fail(e, 'Impossible de terminer la session'),
  });

  const total = (showOverride && amount != null ? amount : price.amount) + session.consumptions;
  const invalid = showOverride && (amount == null || (amount !== price.amount && reason.trim().length < 3));

  return (
    <Modal open={open} onClose={onClose} title={`Terminer — ${tableName}`} subtitle={session.customerName ?? 'Client de passage'}
      footer={
        <>
          <Button variant="ghost" className="push-left" onClick={onClose}>Continuer la partie</Button>
          <Button disabled={invalid} loading={end.isPending && !end.variables} onClick={() => end.mutate(false)}><Square size={16} fill="currentColor" /> Terminer</Button>
          {can('payments.create') && <Button variant="primary" disabled={invalid || (price.needsReview && !showOverride)} loading={end.isPending && !!end.variables} onClick={() => end.mutate(true)}><HandCoins size={18} /> Terminer et encaisser</Button>}
        </>
      }>
      <div className="col" style={{ gap: 16 }}>
        <div className="end-recap">
          <div className="row between"><span className="muted">Temps de jeu</span><b className="tnum">{formatDuration(elapsed)}{session.pausedTotalMs > 0 ? ` (hors pause ${formatDuration(session.pausedTotalMs)})` : ''}</b></div>
          <div className="row between"><span className="muted">Tarif</span><span>{session.planName}</span></div>
          <div className="row between"><span className="muted">{price.label}</span><b className="tnum">{fmtAr(price.amount)}</b></div>
          {session.consumptions > 0 && <div className="row between"><span className="muted">Consommations ajoutées</span><b className="tnum">{fmtAr(session.consumptions)}</b></div>}
          <hr className="divider" style={{ margin: '4px 0' }} />
          <div className="row between" style={{ alignItems: 'flex-end' }}><span style={{ fontWeight: 650 }}>À payer</span><span className="big">{fmtAr(total)}</span></div>
        </div>

        {price.needsReview && (
          <Notice tone="warn" icon={<TriangleAlert size={18} />}>
            <b>Durée au-delà de la grille tarifaire.</b> Aucun tarif « minutes supplémentaires » n’est configuré, le montant n’est donc pas déduit.
            {canOverride ? ' Saisissez le montant à facturer.' : ' La session sera terminée avec un montant provisoire ; un responsable le validera avant l’encaissement.'}
          </Notice>
        )}

        {canOverride && !mustSet && !override && <div><Button variant="ghost" size="sm" onClick={() => setOverride(true)}><Pencil size={15} /> Modifier le montant</Button></div>}
        {showOverride && (
          <div className="form-grid">
            <Field label="Montant du billard à facturer" error={invalid && amount == null ? 'Saisissez un montant' : null}>
              <NumberInput value={amount} onChange={setAmount} suffix="Ar" placeholder={String(price.amount)} />
            </Field>
            <Field label={amount !== price.amount && amount != null ? 'Motif (obligatoire)' : 'Motif'}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={mustSet ? 'ex. 1 h 15 — tarif convenu' : 'ex. geste commercial'} />
            </Field>
          </div>
        )}
      </div>
    </Modal>
  );
}
