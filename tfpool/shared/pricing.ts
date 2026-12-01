/**
 * Moteur de tarification du billard — partagé serveur/client.
 *
 * Principe : la grille est une liste de TRANCHES `{ upTo, price }` (durée maximale en minutes → prix forfaitaire).
 * Rien n'est déduit : si la durée dépasse la dernière tranche et qu'aucune règle « minutes supplémentaires »
 * n'est configurée, le résultat est marqué `needsReview` (le gérant/caissier doit confirmer le montant).
 *
 * Étapes : temps facturable = max(0, durée − tolérance) → arrondi du temps → tranche → supplément éventuel.
 * Les tarifs initiaux (30 min = 5 000 Ar, 1 h = 8 000 Ar) viennent du seed, jamais du code de calcul.
 */

export interface PricingTier {
  /** Durée maximale couverte par cette tranche, en minutes (incluse). */
  upTo: number;
  /** Prix forfaitaire en Ariary. */
  price: number;
}

export type RoundingMode = 'none' | 'up' | 'nearest' | 'down';

export interface PricingConfig {
  tiers: PricingTier[];
  /** Au-delà de la dernière tranche : par palier de N minutes… */
  extraStepMinutes: number | null;
  /** …on ajoute ce prix. null = non configuré → montant à valider. */
  extraStepPrice: number | null;
  /**
   * « Répéter la grille » : au-delà de la dernière tranche (durée T, prix P), chaque tranche de T minutes complète vaut P,
   * et la durée restante (de 1 à T min) est facturée avec la grille elle-même.
   * Exemple TF POOL (30 min = 5 000, 60 min = 8 000) : 1 h 30 = 8 000 + 5 000 ; 2 h = 16 000 ; 2 h 30 = 16 000 + 5 000.
   * Exclusif avec « minutes supplémentaires ». Absent (anciennes sessions) = désactivé → comportement d'origine.
   */
  repeatGrid?: boolean;
  /** Arrondi appliqué au temps facturable avant de chercher la tranche. */
  roundingMode: RoundingMode;
  roundingStepMinutes: number;
  /** Tolérance (minutes offertes avant de basculer de tranche). */
  graceMinutes: number;
}

export interface PriceResult {
  /** Montant en Ariary. */
  amount: number;
  elapsedMinutes: number;
  billedMinutes: number;
  /** Index de la tranche atteinte (ou dernière tranche si dépassement). */
  tierIndex: number;
  extraSteps: number;
  /** Durée au-delà de la grille sans règle de supplément : montant à valider manuellement. */
  needsReview: boolean;
  /** Explication lisible (ticket / interface). */
  label: string;
}

export function normalizeTiers(tiers: PricingTier[]): PricingTier[] {
  return [...tiers]
    .filter((t) => Number.isFinite(t.upTo) && t.upTo > 0 && Number.isFinite(t.price) && t.price >= 0)
    .map((t) => ({ upTo: Math.round(t.upTo), price: Math.round(t.price) }))
    .sort((a, b) => a.upTo - b.upTo);
}

/** Valide une configuration ; retourne la liste des erreurs lisibles (vide = valide). */
export function validatePricingConfig(cfg: PricingConfig): string[] {
  const errors: string[] = [];
  if (!cfg.tiers.length) errors.push('Au moins une tranche de tarif est nécessaire.');
  const seen = new Set<number>();
  let lastPrice = -1;
  for (const t of normalizeTiers(cfg.tiers)) {
    if (seen.has(t.upTo)) errors.push(`Deux tranches ont la même durée (${t.upTo} min).`);
    seen.add(t.upTo);
    if (t.price < lastPrice) errors.push(`La tranche ${t.upTo} min est moins chère qu'une tranche plus courte.`);
    lastPrice = t.price;
  }
  if (cfg.repeatGrid && cfg.extraStepMinutes != null)
    errors.push('Choisissez UNE seule règle au-delà de la dernière tranche : répéter la grille OU des minutes supplémentaires.');
  if ((cfg.extraStepMinutes == null) !== (cfg.extraStepPrice == null))
    errors.push('Les minutes supplémentaires nécessitent à la fois une durée de palier ET un prix.');
  if (cfg.extraStepMinutes != null && cfg.extraStepMinutes <= 0) errors.push('Le palier supplémentaire doit être > 0 minute.');
  if (cfg.extraStepPrice != null && cfg.extraStepPrice < 0) errors.push('Le prix supplémentaire ne peut pas être négatif.');
  if (cfg.graceMinutes < 0) errors.push('La tolérance ne peut pas être négative.');
  if (cfg.roundingMode !== 'none' && cfg.roundingStepMinutes <= 0) errors.push("Le pas d'arrondi doit être > 0 minute.");
  return errors;
}

function fmtMin(m: number): string {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}

export function computeSessionPrice(cfg: PricingConfig, elapsedMs: number): PriceResult {
  const tiers = normalizeTiers(cfg.tiers);
  const elapsedSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const elapsedMinutes = elapsedSeconds / 60;

  if (!tiers.length) {
    return { amount: 0, elapsedMinutes, billedMinutes: 0, tierIndex: -1, extraSteps: 0, needsReview: true, label: 'Aucune grille tarifaire configurée' };
  }

  let t = Math.max(0, elapsedMinutes - Math.max(0, cfg.graceMinutes));
  if (cfg.roundingMode !== 'none' && cfg.roundingStepMinutes > 0) {
    const s = cfg.roundingStepMinutes;
    t = cfg.roundingMode === 'up' ? Math.ceil(t / s) * s : cfg.roundingMode === 'down' ? Math.floor(t / s) * s : Math.round(t / s) * s;
  }

  const idx = tiers.findIndex((tier) => t <= tier.upTo + 1e-9);
  if (idx >= 0) {
    const tier = tiers[idx]!;
    return {
      amount: tier.price,
      elapsedMinutes,
      billedMinutes: t,
      tierIndex: idx,
      extraSteps: 0,
      needsReview: false,
      label: `Tranche jusqu'à ${fmtMin(tier.upTo)}`,
    };
  }

  const lastIdx = tiers.length - 1;
  const last = tiers[lastIdx]!;
  if (cfg.repeatGrid) {
    // n tranches complètes de `last.upTo` minutes, puis le reste (de 1 à last.upTo min) facturé selon la grille.
    const cycle = last.upTo;
    const full = Math.max(1, Math.ceil((t - 1e-9) / cycle) - 1);
    const rest = t - full * cycle;
    const ri = Math.max(0, tiers.findIndex((tier) => rest <= tier.upTo + 1e-9));
    const tier = tiers[ri]!;
    return {
      amount: full * last.price + tier.price,
      elapsedMinutes,
      billedMinutes: t,
      tierIndex: ri,
      extraSteps: full,
      needsReview: false,
      label: `${full} × ${fmtMin(cycle)} + tranche jusqu'à ${fmtMin(tier.upTo)}`,
    };
  }
  if (cfg.extraStepMinutes && cfg.extraStepMinutes > 0 && cfg.extraStepPrice != null) {
    const steps = Math.ceil((t - last.upTo - 1e-9) / cfg.extraStepMinutes);
    return {
      amount: last.price + steps * cfg.extraStepPrice,
      elapsedMinutes,
      billedMinutes: t,
      tierIndex: lastIdx,
      extraSteps: steps,
      needsReview: false,
      label: `${fmtMin(last.upTo)} + ${steps} × ${cfg.extraStepMinutes} min`,
    };
  }
  return {
    amount: last.price,
    elapsedMinutes,
    billedMinutes: t,
    tierIndex: lastIdx,
    extraSteps: 0,
    needsReview: true,
    label: `Au-delà de ${fmtMin(last.upTo)} : tarif supplémentaire non configuré — montant à valider`,
  };
}
