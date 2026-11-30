export const m005 = {
  id: 5,
  name: 'tournois, dépenses',
  sql: `
CREATE TABLE tournaments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  game_type TEXT NOT NULL DEFAULT '8-ball',
  rules TEXT,
  entry_fee INTEGER NOT NULL DEFAULT 0,
  prize_info TEXT,
  format TEXT NOT NULL DEFAULT 'single_elim' CHECK (format IN ('single_elim','round_robin')),
  max_players INTEGER,
  status TEXT NOT NULL DEFAULT 'registration' CHECK (status IN ('registration','in_progress','finished','cancelled')),
  winner_player_id INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);

CREATE TABLE tournament_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id INTEGER NOT NULL REFERENCES tournaments(id),
  customer_id INTEGER REFERENCES customers(id),
  name TEXT NOT NULL,
  phone TEXT,
  seed INTEGER,
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','withdrawn')),
  invoice_id INTEGER REFERENCES invoices(id),  -- facture des frais d'inscription (encaissée en caisse)
  final_rank INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_tplayers_tournament ON tournament_players(tournament_id);

CREATE TABLE tournament_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id INTEGER NOT NULL REFERENCES tournaments(id),
  round INTEGER NOT NULL,
  position INTEGER NOT NULL,
  player_a_id INTEGER REFERENCES tournament_players(id),
  player_b_id INTEGER REFERENCES tournament_players(id),
  score_a INTEGER,
  score_b INTEGER,
  winner_id INTEGER REFERENCES tournament_players(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','in_progress','done','bye')),
  table_id INTEGER REFERENCES billiard_tables(id),
  next_match_id INTEGER REFERENCES tournament_matches(id),
  next_slot TEXT CHECK (next_slot IN ('a','b')),
  scheduled_at INTEGER,
  played_at INTEGER
);
CREATE INDEX idx_tmatches_tournament ON tournament_matches(tournament_id, round, position);

CREATE TABLE expense_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'operating' CHECK (kind IN ('operating','stock')),  -- stock = achats de marchandises (hors charges d'exploitation)
  position INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_expense_categories_name ON expense_categories(name COLLATE NOCASE) WHERE is_active = 1;

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES expense_categories(id),
  label TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  method_id INTEGER REFERENCES payment_methods(id),
  paid_from_register INTEGER NOT NULL DEFAULT 0,   -- prélevé dans le tiroir-caisse ouvert
  supplier_id INTEGER REFERENCES suppliers(id),
  expense_date TEXT NOT NULL,                      -- AAAA-MM-JJ (jour comptable de la dépense)
  note TEXT,
  voided INTEGER NOT NULL DEFAULT 0,
  void_reason TEXT,
  voided_by INTEGER REFERENCES users(id),
  cash_movement_id INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_expenses_date ON expenses(expense_date, category_id);
`,
};
