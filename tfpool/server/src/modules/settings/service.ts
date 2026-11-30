import { getDb } from '../../db/connection';
import { z, zHHMM } from '../../lib/validate';

/**
 * Paramètres généraux : un JSON par « section » dans la table settings.
 * Les valeurs par défaut ci-dessous sont des choix techniques neutres : rien n'est inventé sur l'activité réelle
 * (les horaires d'ouverture, notamment, sont volontairement vides tant que le gérant ne les a pas renseignés).
 */
const day = z.object({ closed: z.boolean(), open: z.union([zHHMM, z.literal('')]), close: z.union([zHHMM, z.literal('')]) });

export const settingsSchemas = {
  business: z.object({
    name: z.string().trim().min(1).max(80),
    tagline: z.string().trim().max(120),
    address: z.string().trim().max(200),
    phone: z.string().trim().max(40),
    email: z.string().trim().max(120),
    currency: z.string().trim().min(1).max(8),
    /** Heure de début de la journée comptable (0 = minuit). Utile si la salle ferme après minuit. */
    businessDayStartHour: z.number().int().min(0).max(12),
  }),
  hours: z.object({ days: z.array(day).length(7) }),
  cash: z.object({
    allowPartialPayment: z.boolean(),
    requireOpenRegister: z.boolean(),
    /** Arrondi (en Ar) des remises en pourcentage. */
    discountRounding: z.number().int().min(1).max(1000),
    defaultFloat: z.number().int().min(0).max(100_000_000),
  }),
  orders: z.object({
    /** Mode de facturation proposé par défaut pour une commande liée à une table occupée. */
    defaultBillingMode: z.enum(['session', 'separate']),
    /** Refuser une commande dont un produit suivi en stock est épuisé (désactiver si le stock n'est pas tenu à jour). */
    blockOutOfStock: z.boolean(),
  }),
  loyalty: z.object({
    enabled: z.boolean(),
    /** 1 point gagné par tranche de X Ar payée (facture soldée). */
    spendPerPoint: z.number().int().min(1).max(10_000_000),
  }),
  ticket: z.object({
    header: z.string().trim().max(300),
    footer: z.string().trim().max(300),
    paperWidth: z.union([z.literal(58), z.literal(80)]),
    showLogo: z.boolean(),
    showStaff: z.boolean(),
    showPhone: z.boolean(),
  }),
  backup: z.object({
    enabled: z.boolean(),
    everyHours: z.number().min(1).max(168),
    keep: z.number().int().min(3).max(365),
    /** Dossier de destination supplémentaire (disque externe, dossier synchronisé…). Vide = dossier par défaut seul. */
    extraDirectory: z.string().trim().max(300),
  }),
  reservations: z.object({
    /** La table est affichée « Réservée » N minutes avant le début d'une réservation. */
    holdMinutes: z.number().int().min(0).max(240),
    defaultDurationMin: z.number().int().min(15).max(720),
  }),
  appearance: z.object({
    logoFile: z.string().nullable(),
  }),
} as const;

export type SettingsSections = { [K in keyof typeof settingsSchemas]: z.infer<(typeof settingsSchemas)[K]> };
export type SectionKey = keyof SettingsSections;
export const SECTION_KEYS = Object.keys(settingsSchemas) as SectionKey[];

const emptyDay = () => ({ closed: false, open: '', close: '' });

export const SETTINGS_DEFAULTS: SettingsSections = {
  business: {
    name: 'TF POOL',
    tagline: 'Billard · Lounge',
    address: '',
    phone: '',
    email: '',
    currency: 'Ar',
    businessDayStartHour: 0,
  },
  hours: { days: Array.from({ length: 7 }, emptyDay) },
  cash: { allowPartialPayment: true, requireOpenRegister: true, discountRounding: 100, defaultFloat: 0 },
  orders: { defaultBillingMode: 'session', blockOutOfStock: true },
  loyalty: { enabled: false, spendPerPoint: 1000 },
  ticket: { header: '', footer: 'Merci de votre visite !', paperWidth: 80, showLogo: true, showStaff: true, showPhone: true },
  backup: { enabled: true, everyHours: 6, keep: 30, extraDirectory: '' },
  reservations: { holdMinutes: 30, defaultDurationMin: 60 },
  appearance: { logoFile: null },
};

let cache: SettingsSections | null = null;
export const invalidateSettingsCache = () => {
  cache = null;
};

export function getAllSettings(): SettingsSections {
  if (cache) return cache;
  const rows = getDb().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const out: Record<string, unknown> = {};
  for (const k of SECTION_KEYS) out[k] = { ...(SETTINGS_DEFAULTS[k] as object) };
  for (const r of rows) {
    if (!(r.key in settingsSchemas)) continue;
    try {
      out[r.key] = { ...(out[r.key] as object), ...(JSON.parse(r.value) as object) };
    } catch {
      /* valeur corrompue : on garde le défaut */
    }
  }
  cache = out as SettingsSections;
  return cache;
}

export function getSetting<K extends SectionKey>(k: K): SettingsSections[K] {
  return getAllSettings()[k];
}

export function saveSetting<K extends SectionKey>(k: K, value: SettingsSections[K], userId: number | null) {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .run(k, JSON.stringify(value), Date.now(), userId);
  invalidateSettingsCache();
}

/** Raccourci : heure de début de journée comptable. */
export const dayCutoffHour = () => getSetting('business').businessDayStartHour;
