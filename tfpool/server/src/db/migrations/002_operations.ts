export const m002 = {
  id: 2,
  name: 'operations: tables, tarifs, sessions, factures, caisse, paiements',
  sql: `
-- ───────────── Tarification ─────────────
CREATE TABLE tariff_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard','special')),
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  tiers TEXT NOT NULL,                       -- JSON [{upTo, price}]
  extra_step_minutes INTEGER,
  extra_step_price INTEGER,
  rounding_mode TEXT NOT NULL DEFAULT 'none' CHECK (rounding_mode IN ('none','up','nearest','down')),
  rounding_step_minutes INTEGER NOT NULL DEFAULT 1,
  grace_minutes INTEGER NOT NULL DEFAULT 0,
  applies_table_ids TEXT,                    -- JSON [ids] ou NULL = toutes
  applies_days TEXT,                         -- JSON [0..6] (lundi=0) ou NULL = tous
  applies_from TEXT,                         -- 'HH:MM'
  applies_to TEXT,
  valid_from INTEGER,
  valid_until INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_tariff_one_default ON tariff_plans(is_default) WHERE is_default = 1 AND is_active = 1;

CREATE TABLE tariff_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT,
  entity TEXT NOT NULL,                      -- plan | promotion
  entity_id INTEGER,
  entity_name TEXT,
  action TEXT NOT NULL,                      -- create | update | deactivate | activate
  before TEXT,
  after TEXT,
  reason TEXT
);
CREATE INDEX idx_tariff_changes_at ON tariff_changes(at DESC);

CREATE TABLE promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  discount_kind TEXT NOT NULL CHECK (discount_kind IN ('percent','fixed')),
  value INTEGER NOT NULL CHECK (value > 0),
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all','billiard','products')),
  is_active INTEGER NOT NULL DEFAULT 1,
  auto_apply INTEGER NOT NULL DEFAULT 0,
  valid_from INTEGER,
  valid_until INTEGER,
  applies_days TEXT,
  applies_from TEXT,
  applies_to TEXT,
  min_amount INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ───────────── Tables de billard ─────────────
CREATE TABLE billiard_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  maintenance INTEGER NOT NULL DEFAULT 0,
  maintenance_note TEXT,
  default_plan_id INTEGER REFERENCES tariff_plans(id),
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_tables_active_name ON billiard_tables(name COLLATE NOCASE) WHERE is_active = 1;

-- ───────────── Tables clients (salon / lounge) : lieu de service des commandes ─────────────
CREATE TABLE lounge_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  seats INTEGER NOT NULL DEFAULT 4,
  position INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_lounge_tables_active_name ON lounge_tables(name COLLATE NOCASE) WHERE is_active = 1;

-- ───────────── Clients ─────────────
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  notes TEXT,
  loyalty_points INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_customers_phone ON customers(phone) WHERE phone IS NOT NULL AND phone <> '';
CREATE INDEX idx_customers_name ON customers(name COLLATE NOCASE);

-- ───────────── Sessions de jeu ─────────────
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES billiard_tables(id),
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT,
  players_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('active','paused','ended','cancelled')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  paused_at INTEGER,
  paused_total_ms INTEGER NOT NULL DEFAULT 0,
  plan_id INTEGER REFERENCES tariff_plans(id),
  plan_name TEXT,
  pricing_snapshot TEXT NOT NULL,            -- JSON PricingConfig figé au démarrage (non rétroactif)
  reservation_id INTEGER,
  billed_minutes REAL,
  computed_amount INTEGER,
  final_amount INTEGER,
  price_overridden INTEGER NOT NULL DEFAULT 0,
  override_reason TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0,
  invoice_id INTEGER,
  note TEXT,
  started_by INTEGER REFERENCES users(id),
  ended_by INTEGER REFERENCES users(id),
  cancel_reason TEXT,
  cancelled_by INTEGER REFERENCES users(id)
);
-- Garantie en base : une table ne peut jamais avoir deux sessions ouvertes.
CREATE UNIQUE INDEX ux_sessions_one_open_per_table ON sessions(table_id) WHERE status IN ('active','paused');
CREATE INDEX idx_sessions_started ON sessions(started_at DESC);
CREATE INDEX idx_sessions_customer ON sessions(customer_id);
CREATE INDEX idx_sessions_status ON sessions(status);

CREATE TABLE session_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  customer_id INTEGER REFERENCES customers(id),
  name TEXT NOT NULL
);
CREATE INDEX idx_session_players_session ON session_players(session_id);
CREATE INDEX idx_session_players_customer ON session_players(customer_id);

CREATE TABLE session_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  type TEXT NOT NULL,                        -- start | pause | resume | end | cancel | override | transfer
  at INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id),
  detail TEXT
);
CREATE INDEX idx_session_events_session ON session_events(session_id);

-- ───────────── Facturation ─────────────
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('session','order','tournament','manual')),
  session_id INTEGER UNIQUE REFERENCES sessions(id),   -- ⇒ une seule facture par session (anti-doublon)
  table_id INTEGER REFERENCES billiard_tables(id),
  lounge_table_id INTEGER REFERENCES lounge_tables(id),   -- « addition » d'une table client
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  subtotal INTEGER NOT NULL DEFAULT 0,
  discount_total INTEGER NOT NULL DEFAULT 0,          -- ≤ 0
  total INTEGER NOT NULL DEFAULT 0,
  paid_amount INTEGER NOT NULL DEFAULT 0,             -- encaissements nets (paiements − remboursements)
  points_earned INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  issued_at INTEGER NOT NULL,
  closed_at INTEGER,
  void_reason TEXT,
  voided_by INTEGER REFERENCES users(id),
  voided_at INTEGER,
  created_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_invoices_status ON invoices(status);
CREATE INDEX idx_invoices_customer ON invoices(customer_id);
CREATE INDEX idx_invoices_lounge ON invoices(lounge_table_id, status);
CREATE INDEX idx_invoices_issued ON invoices(issued_at DESC);

CREATE TABLE invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  kind TEXT NOT NULL CHECK (kind IN ('billiard','product','tournament','discount','custom')),
  stream TEXT NOT NULL CHECK (stream IN ('billiard','drink','food','other','discount')),
  product_id INTEGER,
  order_id INTEGER,
  order_item_id INTEGER,
  promotion_id INTEGER,
  reward_id INTEGER,
  label TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL,
  total INTEGER NOT NULL,
  unit_cost INTEGER NOT NULL DEFAULT 0,               -- coût d'achat figé (marge)
  voided INTEGER NOT NULL DEFAULT 0,
  void_reason TEXT,
  business_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_lines_invoice ON invoice_lines(invoice_id);
CREATE INDEX idx_lines_date ON invoice_lines(business_date, stream);
CREATE INDEX idx_lines_order ON invoice_lines(order_id);
CREATE UNIQUE INDEX ux_lines_one_billiard_per_invoice ON invoice_lines(invoice_id) WHERE kind = 'billiard' AND voided = 0;

-- ───────────── Caisse ─────────────
CREATE TABLE payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cash','mobile','card','other')),
  requires_reference INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE cash_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  opened_at INTEGER NOT NULL,
  opened_by INTEGER NOT NULL REFERENCES users(id),
  opening_float INTEGER NOT NULL DEFAULT 0,
  opening_note TEXT,
  closed_at INTEGER,
  closed_by INTEGER REFERENCES users(id),
  expected_cash INTEGER,
  counted_cash INTEGER,
  difference INTEGER,
  closing_note TEXT,
  closing_detail TEXT                          -- JSON : totaux par moyen de paiement à la clôture
);
CREATE UNIQUE INDEX ux_cash_one_open ON cash_sessions(status) WHERE status = 'open';

CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cash_session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
  kind TEXT NOT NULL CHECK (kind IN ('in','out')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  expense_id INTEGER,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_cash_movements_session ON cash_movements(cash_session_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  cash_session_id INTEGER REFERENCES cash_sessions(id),
  method_id INTEGER NOT NULL REFERENCES payment_methods(id),
  kind TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','refund')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  tendered INTEGER,
  change_given INTEGER,
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','voided')),
  refund_of INTEGER REFERENCES payments(id),
  reason TEXT,
  idempotency_key TEXT UNIQUE,                 -- anti double paiement
  business_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided_at INTEGER,
  voided_by INTEGER REFERENCES users(id),
  void_reason TEXT
);
CREATE INDEX idx_payments_invoice ON payments(invoice_id);
CREATE INDEX idx_payments_date ON payments(business_date, method_id);
CREATE INDEX idx_payments_cash ON payments(cash_session_id);
`,
};
