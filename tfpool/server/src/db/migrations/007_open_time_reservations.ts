export const m007 = {
  id: 7,
  name: 'tarifs : mode demi-heure / heure non définie ; réservations à heure non définie',
  sql: `
-- Mode « demi-heure / heure non définie » (désactivé par défaut sur les bases existantes : le gérant l'active dans Paramètres → Tarifs).
ALTER TABLE tariff_plans ADD COLUMN open_time INTEGER NOT NULL DEFAULT 0;
-- Réservation sans heure de fin : \`end_at\` garde une durée de blocage indicative (voir OPEN_ENDED_HOLD_MIN).
ALTER TABLE reservations ADD COLUMN open_ended INTEGER NOT NULL DEFAULT 0;
`,
};
