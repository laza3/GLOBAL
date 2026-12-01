export const m006 = {
  id: 6,
  name: 'tarifs : règle « répéter la grille » au-delà de la dernière tranche',
  sql: `
-- 1 h 30 = 1 h + 30 min (8 000 + 5 000), 2 h = 2 × 1 h, etc. Désactivée par défaut pour les bases existantes (le gérant l'active dans Paramètres → Tarifs).
ALTER TABLE tariff_plans ADD COLUMN repeat_grid INTEGER NOT NULL DEFAULT 0;
`,
};
