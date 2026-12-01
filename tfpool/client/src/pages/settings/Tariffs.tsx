import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, History, Percent, Plus, Star, TriangleAlert, Trash2, Pencil } from 'lucide-react';
import clsx from 'clsx';
import { computeSessionPrice, validatePricingConfig, type PricingConfig } from '@shared/pricing';
import { api } from '@/api/client';
import type { Plan, Promotion, TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Field, Input, Modal, Notice, NumberInput, Segmented, Select, Skeleton, Switch } from '@/components/ui';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDateTime } from '@/lib/format';
import { DAYS_SHORT, SectionCard } from './common';

const dur = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60} h` : m > 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`);
const toLocalDate = (ms: number | null) => (ms ? new Date(ms + 3 * 3600_000).toISOString().slice(0, 10) : '');
const fromLocalDate = (d: string, endOfDay = false) => (d ? Date.parse(d + (endOfDay ? 'T23:59:59Z' : 'T00:00:00Z')) - 3 * 3600_000 : null);

export function TariffsSection() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ['tariffs', 'plans'], queryFn: () => api.get<{ plans: Plan[] }>('/tariffs/plans') });
  const promos = useQuery({ queryKey: ['tariffs', 'promotions'], queryFn: () => api.get<{ promotions: Promotion[] }>('/tariffs/promotions') });
  const canEdit = can('tariffs.manage');
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [promo, setPromo] = useState<Promotion | 'new' | null>(null);
  const [history, setHistory] = useState(false);

  const setDefault = useMutation({ mutationFn: (id: number) => api.post(`/tariffs/plans/${id}/default`), onSuccess: () => { toast.success('Tarif par défaut modifié'); void qc.invalidateQueries({ queryKey: ['tariffs'] }); }, onError: (e) => toast.fail(e) });
  const toggle = useMutation({ mutationFn: (v: { id: number; active: boolean }) => api.post(`/tariffs/plans/${v.id}/active`, { active: v.active }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['tariffs'] }), onError: (e) => toast.fail(e) });
  const togglePromo = useMutation({ mutationFn: (v: { id: number; active: boolean }) => api.post(`/tariffs/promotions/${v.id}/active`, { active: v.active }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['tariffs'] }), onError: (e) => toast.fail(e) });

  const def = plans.data?.plans.find((p) => p.isDefault);
  const unresolved = def && def.extraStepMinutes == null && !def.repeatGrid && !def.openTime;

  return (
    <div className="col" style={{ gap: 16 }}>
      <Notice tone="brand" icon={<Clock size={18} />}>
        Les modifications de tarif s’appliquent aux <b>nouvelles sessions uniquement</b> : chaque session garde la grille en vigueur à son démarrage, y compris pendant qu’elle est en cours. Chaque changement est historisé avec son auteur.
      </Notice>
      {unresolved && (
        <Notice tone="warn" icon={<TriangleAlert size={18} />}>
          <b>Tarif au-delà de {def!.tiers.length ? dur(def!.tiers[def!.tiers.length - 1]!.upTo) : 'la dernière tranche'} non défini.</b> Les sessions plus longues ne sont pas facturées automatiquement : le montant est « à valider » par un responsable avant encaissement. Choisissez une règle (« répéter la grille » ou « minutes supplémentaires ») dans le tarif par défaut pour automatiser.
        </Notice>
      )}
      <SectionCard title="Grilles tarifaires" subtitle="Le tarif par défaut s’applique sauf tarif particulier correspondant (tables, jours, horaires)."
        actions={<div className="row gap-8"><Button size="sm" variant="ghost" onClick={() => setHistory(true)}><History size={15} /> Historique</Button>{canEdit && <Button size="sm" variant="primary" onClick={() => setEditing('new')}><Plus size={15} /> Tarif particulier</Button>}</div>}>
        {plans.isLoading ? <Skeleton h={120} /> : (
          <div className="col" style={{ gap: 12 }}>
            {plans.data!.plans.map((p) => (
              <div key={p.id} className="card" style={{ background: 'var(--surface-2)', padding: 16, opacity: p.isActive ? 1 : 0.6 }}>
                <div className="row between" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div className="row gap-8" style={{ flexWrap: 'wrap' }}><b style={{ fontSize: 16 }}>{p.name}</b>{p.isDefault && <Badge tone="brand"><Star size={12} /> Par défaut</Badge>}{p.kind === 'special' && <Badge tone="info">Particulier</Badge>}{!p.isActive && <Badge tone="bad">Désactivé</Badge>}<Badge>v{p.version}</Badge></div>
                    {p.description && <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>{p.description}</div>}
                  </div>
                  {canEdit && (
                    <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
                      <Button size="sm" variant="outline" onClick={() => setEditing(p)}><Pencil size={14} /> Modifier</Button>
                      {!p.isDefault && p.isActive && <Button size="sm" variant="ghost" onClick={() => setDefault.mutate(p.id)}>Définir par défaut</Button>}
                      {!p.isDefault && <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: p.id, active: !p.isActive })}>{p.isActive ? 'Désactiver' : 'Réactiver'}</Button>}
                    </div>
                  )}
                </div>
                <div className="chips" style={{ marginTop: 12 }}>
                  {p.tiers.map((t) => <span key={t.upTo} className="chip" style={{ cursor: 'default' }}>≤ {dur(t.upTo)} <b style={{ color: 'var(--text)' }}>{fmtAr(t.price)}</b></span>)}
                  {p.openTime ? <span className="chip active" style={{ cursor: 'default' }}>demi-heure / heure non définie : {fmtAr(Math.round(((p.tiers[p.tiers.length - 1]?.price ?? 0) * (p.tiers[0]?.upTo ?? 30)) / (p.tiers[p.tiers.length - 1]?.upTo ?? 60)))} par demi-heure au tarif horaire</span> : p.repeatGrid ? <span className="chip active" style={{ cursor: 'default' }}>au-delà : la grille se répète toutes les {dur(p.tiers[p.tiers.length - 1]?.upTo ?? 60)}</span> : p.extraStepMinutes != null ? <span className="chip active" style={{ cursor: 'default' }}>au-delà : +{fmtAr(p.extraStepPrice ?? 0)} / {dur(p.extraStepMinutes)} entamées</span> : <span className="chip" style={{ cursor: 'default', color: 'var(--warn)' }}>au-delà : non défini (à valider)</span>}
                </div>
                <div className="faint" style={{ fontSize: 12.5, marginTop: 10 }}>
                  {[p.graceMinutes ? `tolérance ${p.graceMinutes} min` : null, p.roundingMode !== 'none' ? `arrondi du temps ${{ up: 'au supérieur', down: 'à l’inférieur', nearest: 'au plus proche' }[p.roundingMode]} (${p.roundingStepMinutes} min)` : null, p.appliesDays ? `jours : ${p.appliesDays.map((d) => DAYS_SHORT[d]).join(' ')}` : null, p.appliesFrom && p.appliesTo ? `de ${p.appliesFrom} à ${p.appliesTo}` : null, p.appliesTableIds ? `${p.appliesTableIds.length} table(s)` : null, p.validFrom || p.validUntil ? `du ${toLocalDate(p.validFrom) || '…'} au ${toLocalDate(p.validUntil) || '…'}` : null].filter(Boolean).join(' · ') || 'Sans arrondi ni tolérance'}
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Promotions" subtitle="Remises sélectionnables à l’encaissement (pourcentage ou montant fixe), avec période et horaires facultatifs."
        actions={canEdit && <Button size="sm" variant="primary" onClick={() => setPromo('new')}><Plus size={15} /> Promotion</Button>}>
        {promos.isLoading ? <Skeleton h={60} /> : !promos.data?.promotions.length ? <div className="muted">Aucune promotion. Les remises manuelles (avec motif) restent possibles à l’encaissement.</div> : (
          promos.data.promotions.map((p) => (
            <div key={p.id} className="tx-row" style={{ opacity: p.isActive ? 1 : 0.55 }}>
              <div className="avatar brand"><Percent size={16} /></div>
              <div className="grow"><b>{p.name}</b><div className="faint" style={{ fontSize: 12 }}>{p.discountKind === 'percent' ? `${p.value} %` : fmtAr(p.value)} · {{ all: 'tout', billiard: 'billard', products: 'consommations' }[p.scope]}{p.minAmount ? ` · dès ${fmtAr(p.minAmount)}` : ''}{p.validUntil ? ` · jusqu’au ${toLocalDate(p.validUntil)}` : ''}</div></div>
              {p.isActive && p.applicableNow === false && <Badge tone="warn">Hors période</Badge>}
              {canEdit && <><Button size="sm" variant="ghost" onClick={() => setPromo(p)}>Modifier</Button><Switch checked={p.isActive} onChange={(v) => togglePromo.mutate({ id: p.id, active: v })} /></>}
            </div>
          ))
        )}
      </SectionCard>

      {editing && <PlanModal plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {promo && <PromoModal promo={promo === 'new' ? null : promo} onClose={() => setPromo(null)} />}
      <HistoryModal open={history} onClose={() => setHistory(false)} />
    </div>
  );
}

function PlanModal({ plan, onClose }: { plan: Plan | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const tables = useQuery({ queryKey: ['tables'], queryFn: () => api.get<{ tables: TableDto[] }>('/tables'), staleTime: 60_000 });
  const special = !plan || plan.kind === 'special';
  const [name, setName] = useState(plan?.name ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [tiers, setTiers] = useState<{ upTo: number | null; price: number | null }[]>(plan?.tiers.map((t) => ({ ...t })) ?? [{ upTo: 30, price: null }, { upTo: 60, price: null }]);
  const [beyond, setBeyond] = useState<'none' | 'repeat' | 'step' | 'open'>(plan?.openTime ? 'open' : plan?.repeatGrid ? 'repeat' : plan?.extraStepMinutes != null ? 'step' : 'none');
  const extra = beyond === 'step';
  const [extraMin, setExtraMin] = useState<number | null>(plan?.extraStepMinutes ?? 30);
  const [extraPrice, setExtraPrice] = useState<number | null>(plan?.extraStepPrice ?? null);
  const [rounding, setRounding] = useState<Plan['roundingMode']>(plan?.roundingMode ?? 'none');
  const [step, setStep] = useState<number | null>(plan?.roundingStepMinutes ?? 5);
  const [grace, setGrace] = useState<number | null>(plan?.graceMinutes ?? 0);
  const [priority, setPriority] = useState<number | null>(plan?.priority ?? 10);
  const [days, setDays] = useState<number[]>(plan?.appliesDays ?? []);
  const [from, setFrom] = useState(plan?.appliesFrom ?? '');
  const [to, setTo] = useState(plan?.appliesTo ?? '');
  const [tableIds, setTableIds] = useState<number[]>(plan?.appliesTableIds ?? []);
  const [vFrom, setVFrom] = useState(toLocalDate(plan?.validFrom ?? null));
  const [vTo, setVTo] = useState(toLocalDate(plan?.validUntil ?? null));
  const [reason, setReason] = useState('');
  const [simMin, setSimMin] = useState<number | null>(45);
  const [simMode, setSimMode] = useState<'hourly' | 'block'>('hourly');

  const cfg: PricingConfig = useMemo(() => ({
    tiers: tiers.filter((t) => t.upTo && t.price != null).map((t) => ({ upTo: t.upTo!, price: t.price! })),
    extraStepMinutes: extra ? extraMin : null, extraStepPrice: extra ? extraPrice : null, repeatGrid: beyond === 'repeat', openTime: beyond === 'open',
    roundingMode: rounding, roundingStepMinutes: step ?? 1, graceMinutes: grace ?? 0,
  }), [tiers, extra, beyond, extraMin, extraPrice, rounding, step, grace]);
  const errors = useMemo(() => {
    const e = validatePricingConfig(cfg);
    if (tiers.some((t) => !t.upTo || t.price == null)) e.unshift('Complétez toutes les tranches (durée et prix).');
    if (!name.trim()) e.unshift('Donnez un nom au tarif.');
    if ((from && !to) || (!from && to)) e.push("Renseignez l'heure de début ET de fin.");
    return e;
  }, [cfg, tiers, name, from, to]);
  const sim = simMin != null ? computeSessionPrice({ ...cfg, sessionMode: simMode }, simMin * 60_000) : null;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), description: description.trim() || null, priority: priority ?? 0, tiers: cfg.tiers, extraStepMinutes: cfg.extraStepMinutes, extraStepPrice: cfg.extraStepPrice, repeatGrid: !!cfg.repeatGrid, openTime: !!cfg.openTime,
        roundingMode: rounding, roundingStepMinutes: step ?? 1, graceMinutes: grace ?? 0,
        appliesTableIds: special && tableIds.length ? tableIds : null, appliesDays: special && days.length ? days : null,
        appliesFrom: special && from ? from : null, appliesTo: special && to ? to : null, validFrom: special ? fromLocalDate(vFrom) : null, validUntil: special ? fromLocalDate(vTo, true) : null, reason: reason.trim() || null,
      };
      return plan ? api.put(`/tariffs/plans/${plan.id}`, body) : api.post('/tariffs/plans', body);
    },
    onSuccess: () => { toast.success(plan ? 'Tarif modifié' : 'Tarif créé', 'Applicable aux nouvelles sessions.'); void qc.invalidateQueries({ queryKey: ['tariffs'] }); onClose(); },
    onError: (e) => toast.fail(e, 'Enregistrement impossible'),
  });
  const toggleIn = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  return (
    <Modal open onClose={onClose} size="wide" title={plan ? `Modifier « ${plan.name} »` : 'Nouveau tarif particulier'} subtitle="Rien n’est déduit automatiquement : saisissez exactement les tranches souhaitées."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={errors.length > 0} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 18 }}>
        <div className="form-grid">
          <Field label="Nom du tarif"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Heures creuses" /></Field>
          <Field label="Description (facultatif)"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>

        <div className="col" style={{ gap: 8 }}>
          <span className="label">Tranches de facturation (prix forfaitaire jusqu’à la durée indiquée)</span>
          {tiers.map((t, i) => (
            <div key={i} className="row" style={{ gap: 10 }}>
              <div className="grow"><NumberInput value={t.upTo} onChange={(v) => setTiers(tiers.map((x, j) => (j === i ? { ...x, upTo: v } : x)))} suffix="min" min={1} max={1440} /></div>
              <div className="grow"><NumberInput value={t.price} onChange={(v) => setTiers(tiers.map((x, j) => (j === i ? { ...x, price: v } : x)))} suffix="Ar" /></div>
              <Button variant="ghost" icon size="sm" disabled={tiers.length <= 1} onClick={() => setTiers(tiers.filter((_, j) => j !== i))} aria-label="Supprimer la tranche"><Trash2 size={15} /></Button>
            </div>
          ))}
          <div><Button size="sm" variant="outline" onClick={() => setTiers([...tiers, { upTo: null, price: null }])}><Plus size={14} /> Ajouter une tranche</Button></div>
        </div>

        <div className="col" style={{ gap: 10 }}>
          <Field label="Au-delà de la dernière tranche">
            <Select value={beyond} onChange={(e) => setBeyond(e.target.value as typeof beyond)}>
              <option value="open">Demi-heure / heure non définie (recommandé pour TF POOL)</option>
              <option value="repeat">Répéter la grille (tranches complètes, puis le reste selon la grille)</option>
              <option value="step">Ajouter un prix par palier de minutes entamé</option>
              <option value="none">Aucune règle : montant à valider par un responsable</option>
            </Select>
          </Field>
          {beyond === 'open' && (() => {
            const first = cfg.tiers[0]; const last = cfg.tiers[cfg.tiers.length - 1];
            const ok = cfg.tiers.length >= 2 && first && last;
            const ex = (m: number, mode: 'hourly' | 'block') => `${dur(m)} = ${fmtAr(computeSessionPrice({ ...cfg, sessionMode: mode }, m * 60_000).amount)}`;
            return (
              <div className="col" style={{ gap: 6 }}>
                <div className="faint" style={{ fontSize: 13 }}>Le serveur choisit, à chaque partie : <b>« Heure non définie »</b> (le client paie le temps joué) ou <b>« 30 minutes »</b> (le client annonce une demi-heure). Il faut deux tranches : la demi-heure et l’heure.</div>
                {ok && <div className="faint" style={{ fontSize: 13 }}>• Heure non définie : {first!.price.toLocaleString('fr-FR')} Ar jusqu’à {first!.upTo} min, puis {last!.price.toLocaleString('fr-FR')} Ar l’heure ({Math.round(last!.price * first!.upTo / last!.upTo).toLocaleString('fr-FR')} Ar par demi-heure entamée) — {[first!.upTo * 3, last!.upTo * 2, first!.upTo * 5].map((m) => ex(m, 'hourly')).join(' · ')}.</div>}
                {ok && <div className="faint" style={{ fontSize: 13 }}>• 30 minutes : {first!.price.toLocaleString('fr-FR')} Ar chaque demi-heure entamée — {[first!.upTo, first!.upTo * 2, first!.upTo * 3].map((m) => ex(m, 'block')).join(' · ')}.</div>}
              </div>
            );
          })()}
          {beyond === 'repeat' && (
            <div className="faint" style={{ fontSize: 13 }}>
              Chaque tranche complète de {cfg.tiers.length ? dur(Math.max(...cfg.tiers.map((x) => x.upTo))) : '…'} vaut le prix de la dernière tranche, et la durée restante est facturée avec la grille.
              {cfg.tiers.length > 0 && !errors.length ? (
                <> Exemples : {[1.5, 2, 2.5].map((k) => { const m = Math.round(Math.max(...cfg.tiers.map((x) => x.upTo)) * k); return `${dur(m)} = ${fmtAr(computeSessionPrice(cfg, m * 60_000).amount)}`; }).join(' · ')}.</>
              ) : null}
            </div>
          )}
          {beyond === 'step' && (
            <div className="form-grid">
              <Field label="Par palier de"><NumberInput value={extraMin} onChange={setExtraMin} suffix="min" min={1} max={240} /></Field>
              <Field label="Ajouter" hint="Tout palier entamé est dû."><NumberInput value={extraPrice} onChange={setExtraPrice} suffix="Ar" /></Field>
            </div>
          )}
          {beyond === 'none' && <div className="faint" style={{ fontSize: 13 }}>Au-delà de la dernière tranche, le montant devra être validé manuellement par un responsable avant l’encaissement.</div>}
        </div>

        <div className="form-grid">
          <Field label="Arrondi du temps de jeu avant tarification"><Select value={rounding} onChange={(e) => setRounding(e.target.value as Plan['roundingMode'])}><option value="none">Aucun (minute exacte)</option><option value="up">Au palier supérieur</option><option value="nearest">Au palier le plus proche</option><option value="down">Au palier inférieur</option></Select></Field>
          <Field label="Pas d’arrondi"><NumberInput value={step} onChange={setStep} suffix="min" min={1} max={120} disabled={rounding === 'none'} /></Field>
          <Field label="Tolérance" hint="Minutes offertes avant de passer à la tranche suivante."><NumberInput value={grace} onChange={setGrace} suffix="min" min={0} max={60} /></Field>
          {special && <Field label="Priorité" hint="En cas de plusieurs tarifs applicables, le plus haut gagne."><NumberInput value={priority} onChange={setPriority} min={0} max={100} /></Field>}
        </div>

        {special && (
          <div className="col" style={{ gap: 12 }}>
            <span className="label">Conditions d’application (laisser vide = toujours)</span>
            <div className="chips">{DAYS_SHORT.map((d, i) => <button key={d} className={clsx('chip', days.includes(i) && 'active')} onClick={() => setDays(toggleIn(days, i))}>{d}</button>)}</div>
            <div className="form-grid">
              <Field label="De (heure)"><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="À (heure)" hint="Une plage de nuit est possible (ex. 22:00 → 02:00)."><Input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
              <Field label="Valable à partir du"><Input type="date" value={vFrom} onChange={(e) => setVFrom(e.target.value)} /></Field>
              <Field label="Jusqu’au (inclus)"><Input type="date" value={vTo} onChange={(e) => setVTo(e.target.value)} /></Field>
            </div>
            <div className="chips">{(tables.data?.tables ?? []).map((t) => <button key={t.id} className={clsx('chip', tableIds.includes(t.id) && 'active')} onClick={() => setTableIds(toggleIn(tableIds, t.id))}>{t.name}</button>)}</div>
            <div className="faint" style={{ fontSize: 12 }}>Tables concernées : {tableIds.length ? `${tableIds.length} sélectionnée(s)` : 'toutes'}.</div>
          </div>
        )}

        <div className="card" style={{ background: 'var(--surface-2)', padding: 16 }}>
          <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
            <div><div className="label">Simulateur</div><div className="faint" style={{ fontSize: 12 }}>Testez votre grille avant d’enregistrer</div></div>
            <div className="row gap-8">{beyond === 'open' && <Segmented value={simMode} onChange={setSimMode} options={[{ value: 'hourly', label: 'Heure non définie' }, { value: 'block', label: '30 min' }]} />}<div style={{ width: 130 }}><NumberInput value={simMin} onChange={setSimMin} suffix="min" /></div><span className="muted">→</span>{sim && <b className="tnum" style={{ fontSize: 20, color: sim.needsReview ? 'var(--warn)' : 'var(--brand-text)' }}>{fmtAr(sim.amount)}</b>}</div>
          </div>
          {sim && <div className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>{sim.label}</div>}
        </div>

        {errors.length > 0 && <Notice tone="warn" icon={<TriangleAlert size={18} />}>{errors[0]}</Notice>}
        <Field label="Motif de la modification (facultatif, conservé dans l’historique)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. nouvelle grille 2026" /></Field>
      </div>
    </Modal>
  );
}

function PromoModal({ promo, onClose }: { promo: Promotion | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(promo?.name ?? '');
  const [kind, setKind] = useState<'percent' | 'fixed'>(promo?.discountKind ?? 'percent');
  const [value, setValue] = useState<number | null>(promo?.value ?? null);
  const [scope, setScope] = useState<Promotion['scope']>(promo?.scope ?? 'all');
  const [min, setMin] = useState<number | null>(promo?.minAmount ?? 0);
  const [vFrom, setVFrom] = useState(toLocalDate(promo?.validFrom ?? null));
  const [vTo, setVTo] = useState(toLocalDate(promo?.validUntil ?? null));
  const [days, setDays] = useState<number[]>(promo?.appliesDays ?? []);
  const [from, setFrom] = useState(promo?.appliesFrom ?? '');
  const [to, setTo] = useState(promo?.appliesTo ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), discountKind: kind, value, scope, autoApply: false, minAmount: min ?? 0, validFrom: fromLocalDate(vFrom), validUntil: fromLocalDate(vTo, true), appliesDays: days.length ? days : null, appliesFrom: from && to ? from : null, appliesTo: from && to ? to : null };
      return promo ? api.put(`/tariffs/promotions/${promo.id}`, body) : api.post('/tariffs/promotions', body);
    },
    onSuccess: () => { toast.success('Promotion enregistrée'); void qc.invalidateQueries({ queryKey: ['tariffs'] }); onClose(); },
    onError: (e) => toast.fail(e),
  });
  useEffect(() => { if (kind === 'percent' && value && value > 100) setValue(100); }, [kind, value]);
  return (
    <Modal open onClose={onClose} title={promo ? 'Modifier la promotion' : 'Nouvelle promotion'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim() || !value} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Happy hour semaine" /></Field>
        <Segmented value={kind} onChange={setKind} options={[{ value: 'percent', label: 'Pourcentage' }, { value: 'fixed', label: 'Montant fixe' }]} />
        <div className="form-grid">
          <Field label="Valeur"><NumberInput value={value} onChange={setValue} suffix={kind === 'percent' ? '%' : 'Ar'} max={kind === 'percent' ? 100 : undefined} /></Field>
          <Field label="S’applique à"><Select value={scope} onChange={(e) => setScope(e.target.value as Promotion['scope'])}><option value="all">Toute la facture</option><option value="billiard">Billard uniquement</option><option value="products">Consommations uniquement</option></Select></Field>
          <Field label="Montant minimum de facture"><NumberInput value={min} onChange={setMin} suffix="Ar" /></Field>
        </div>
        <div className="chips">{DAYS_SHORT.map((d, i) => <button key={d} className={clsx('chip', days.includes(i) && 'active')} onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])}>{d}</button>)}</div>
        <div className="form-grid">
          <Field label="De (heure)"><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="À (heure)"><Input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Valable à partir du"><Input type="date" value={vFrom} onChange={(e) => setVFrom(e.target.value)} /></Field>
          <Field label="Jusqu’au (inclus)"><Input type="date" value={vTo} onChange={(e) => setVTo(e.target.value)} /></Field>
        </div>
      </div>
    </Modal>
  );
}

interface Change { id: number; at: number; username: string; entity: string; entityName: string; action: string; before: any; after: any; reason: string | null }

function HistoryModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['tariffs', 'history'], queryFn: () => api.get<{ total: number; items: Change[] }>('/tariffs/history?limit=100'), enabled: open });
  const verb: Record<string, string> = { create: 'Création', update: 'Modification', set_default: 'Tarif par défaut', activate: 'Réactivation', deactivate: 'Désactivation' };
  const sum = (c: Change) => {
    const t = (x: any) => (x?.tiers ? x.tiers.map((y: any) => `${dur(y.upTo)} ${fmtAr(y.price)}`).join(' · ') : null);
    return c.action === 'update' || c.action === 'create' ? (c.before && t(c.before) ? `${t(c.before)} → ${t(c.after)}` : t(c.after)) : null;
  };
  return (
    <Modal open={open} onClose={onClose} size="wide" title="Historique des modifications" subtitle="Qui a changé quoi, et quand.">
      {!q.data ? <Skeleton h={160} /> : !q.data.items.length ? <div className="muted">Aucune modification enregistrée.</div> : (
        <table className="data"><thead><tr><th>Date</th><th>Responsable</th><th>Élément</th><th>Détail</th></tr></thead>
          <tbody>{q.data.items.map((c) => (
            <tr key={c.id}><td className="muted">{fmtDateTime(c.at)}</td><td>{c.username}</td><td><b>{c.entityName}</b><div className="faint" style={{ fontSize: 12 }}>{c.entity === 'plan' ? 'Tarif' : 'Promotion'} · {verb[c.action] ?? c.action}</div></td><td className="muted" style={{ fontSize: 13 }}>{sum(c)}{c.reason && <div>« {c.reason} »</div>}</td></tr>
          ))}</tbody></table>
      )}
    </Modal>
  );
}
