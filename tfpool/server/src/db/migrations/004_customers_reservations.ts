export const m004 = {
  id: 4,
  name: 'fidélité, réservations',
  sql: `
CREATE TABLE loyalty_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  points_cost INTEGER NOT NULL CHECK (points_cost > 0),
  discount_kind TEXT NOT NULL CHECK (discount_kind IN ('fixed','percent')),
  value INTEGER NOT NULL CHECK (value > 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE loyalty_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  points INTEGER NOT NULL,                      -- signé
  kind TEXT NOT NULL CHECK (kind IN ('earn','redeem','adjust','reversal')),
  invoice_id INTEGER REFERENCES invoices(id),
  reward_id INTEGER REFERENCES loyalty_rewards(id),
  balance_after INTEGER NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_loyalty_customer ON loyalty_ledger(customer_id, created_at DESC);

CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES billiard_tables(id),
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT NOT NULL,
  phone TEXT,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min > 0),
  players INTEGER NOT NULL DEFAULT 2,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','in_progress','done','cancelled')),
  session_id INTEGER REFERENCES sessions(id),
  cancel_reason TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_reservations_table_time ON reservations(table_id, start_at);
CREATE INDEX idx_reservations_start ON reservations(start_at);
`,
};
