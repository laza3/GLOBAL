import type { DB } from './connection';
import { DEFAULT_ROLES } from '@shared/permissions';

/**
 * Configuration initiale — idempotente. NE crée AUCUNE donnée d'exploitation (ni client, ni vente, ni produit factice).
 * Seules les valeurs communiquées par TF POOL (tarifs 30 min / 1 h, 5 tables) et des réglages neutres sont insérés.
 */
export function seedDefaults(db: DB) {
  const now = Date.now();

  db.transaction(() => {
    // Rôles
    const roleCount = (db.prepare('SELECT COUNT(*) AS n FROM roles').get() as { n: number }).n;
    if (roleCount === 0) {
      const ins = db.prepare('INSERT INTO roles (key, name, description, is_system, permissions, created_at, updated_at) VALUES (?,?,?,?,?,?,?)');
      for (const r of DEFAULT_ROLES) ins.run(r.key, r.name, r.description, r.isSystem ? 1 : 0, JSON.stringify(r.permissions), now, now);
    }

    // Moyens de paiement (le gérant peut en ajouter / désactiver)
    const pmCount = (db.prepare('SELECT COUNT(*) AS n FROM payment_methods').get() as { n: number }).n;
    if (pmCount === 0) {
      const ins = db.prepare('INSERT INTO payment_methods (key, name, kind, requires_reference, is_active, position, created_at) VALUES (?,?,?,?,?,?,?)');
      ins.run('cash', 'Espèces', 'cash', 0, 1, 1, now);
      ins.run('mvola', 'MVola', 'mobile', 1, 1, 2, now);
      ins.run('orange_money', 'Orange Money', 'mobile', 1, 1, 3, now);
      ins.run('airtel_money', 'Airtel Money', 'mobile', 1, 1, 4, now);
    }

    // Tarif standard communiqué par TF POOL : 30 min = 5 000 Ar, 1 h = 8 000 Ar. Mode « demi-heure / heure non définie » (règle indiquée par le
    // gérant) : au-delà de la demi-heure, 8 000 Ar l'heure compté par demi-heure entamée (1 h 30 = 12 000, 2 h = 16 000) ; modifiable dans Paramètres → Tarifs.
    const planCount = (db.prepare('SELECT COUNT(*) AS n FROM tariff_plans').get() as { n: number }).n;
    if (planCount === 0) {
      db.prepare(
        `INSERT INTO tariff_plans (name, description, kind, is_default, is_active, priority, tiers, extra_step_minutes, extra_step_price, repeat_grid, open_time,
           rounding_mode, rounding_step_minutes, grace_minutes, version, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        'Tarif standard',
        '30 min = 5 000 Ar, 1 h = 8 000 Ar. Heure non définie : au-delà de la demi-heure, 8 000 Ar l’heure par demi-heure entamée (1 h 30 = 12 000 Ar, 2 h = 16 000 Ar). Demi-heure annoncée : 5 000 Ar chacune.',
        'standard', 1, 1, 0,
        JSON.stringify([{ upTo: 30, price: 5000 }, { upTo: 60, price: 8000 }]),
        null, null, 0, 1, 'none', 1, 0, 1, now, now,
      );
    }

    // 5 tables de billard
    const tableCount = (db.prepare('SELECT COUNT(*) AS n FROM billiard_tables').get() as { n: number }).n;
    if (tableCount === 0) {
      const ins = db.prepare('INSERT INTO billiard_tables (name, position, created_at) VALUES (?,?,?)');
      for (let i = 1; i <= 5; i++) ins.run(`Billard ${i}`, i, now);
    }

    // 12 tables clients (salon) : lieu de service des commandes, avec addition ouverte par table
    const loungeCount = (db.prepare('SELECT COUNT(*) AS n FROM lounge_tables').get() as { n: number }).n;
    if (loungeCount === 0) {
      const ins = db.prepare('INSERT INTO lounge_tables (name, seats, position, created_at) VALUES (?,?,?,?)');
      for (let i = 1; i <= 12; i++) ins.run(`Table ${i}`, 4, i, now);
    }

    // Catégories de produits / dépenses (listes de départ, modifiables)
    const catCount = (db.prepare('SELECT COUNT(*) AS n FROM product_categories').get() as { n: number }).n;
    if (catCount === 0) {
      const ins = db.prepare('INSERT INTO product_categories (name, kind, position, created_at) VALUES (?,?,?,?)');
      ins.run('Boissons', 'drink', 1, now);
      ins.run('Restauration', 'food', 2, now);
    }
    const expCount = (db.prepare('SELECT COUNT(*) AS n FROM expense_categories').get() as { n: number }).n;
    if (expCount === 0) {
      const ins = db.prepare('INSERT INTO expense_categories (name, kind, position, created_at) VALUES (?,?,?,?)');
      [['Loyer', 'operating'], ['Électricité', 'operating'], ['Eau', 'operating'], ['Salaires', 'operating'],
       ['Achats de stock', 'stock'], ['Entretien', 'operating'], ['Autres dépenses', 'operating']].forEach(([n, k], i) =>
        ins.run(n, k, i + 1, now),
      );
    }
  })();
}
