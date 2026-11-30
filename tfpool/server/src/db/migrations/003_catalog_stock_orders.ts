export const m003 = {
  id: 3,
  name: 'catalogue, stock, commandes',
  sql: `
CREATE TABLE product_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'drink' CHECK (kind IN ('drink','food','other')),   -- alimente les revenus « boissons » / « restauration »
  position INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_product_categories_name ON product_categories(name COLLATE NOCASE) WHERE is_active = 1;

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES product_categories(id),
  kind TEXT NOT NULL DEFAULT 'item' CHECK (kind IN ('item','ingredient')),   -- ingredient = non vendu, consommé par les recettes
  sku TEXT,
  unit TEXT NOT NULL DEFAULT 'unité',
  sale_price INTEGER NOT NULL DEFAULT 0,
  purchase_price INTEGER NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 0,
  stock_qty REAL NOT NULL DEFAULT 0,
  low_stock_threshold REAL NOT NULL DEFAULT 0,
  supplier_id INTEGER REFERENCES suppliers(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_products_name ON products(name COLLATE NOCASE) WHERE is_active = 1;
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE product_components (
  product_id INTEGER NOT NULL REFERENCES products(id),
  component_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL CHECK (qty > 0),
  PRIMARY KEY (product_id, component_id)
);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (type IN ('initial','purchase','sale','sale_cancel','adjustment','loss','damage','expired','return')),
  qty REAL NOT NULL,                           -- signé : + entrée, − sortie
  unit_cost INTEGER,
  balance_after REAL NOT NULL,
  supplier_id INTEGER REFERENCES suppliers(id),
  ref_type TEXT,                               -- order | recipe | …
  ref_id INTEGER,
  note TEXT,
  business_date TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_stock_mov_product ON stock_movements(product_id, created_at DESC);
CREATE INDEX idx_stock_mov_date ON stock_movements(business_date, type);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','preparing','ready','served','cancelled')),
  table_id INTEGER REFERENCES billiard_tables(id),          -- table de billard où la commande est servie
  lounge_table_id INTEGER REFERENCES lounge_tables(id),     -- table client (salon) où la commande est servie
  session_id INTEGER REFERENCES sessions(id),
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT,
  invoice_id INTEGER REFERENCES invoices(id),
  -- session : ajoutée à la facture de la session de billard ; tab : addition de la table client ; separate : facture à part
  billing_mode TEXT NOT NULL DEFAULT 'separate' CHECK (billing_mode IN ('session','tab','separate')),
  note TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  served_at INTEGER,
  cancelled_at INTEGER,
  cancelled_by INTEGER REFERENCES users(id),
  cancel_reason TEXT
);
CREATE INDEX idx_orders_status ON orders(status, created_at DESC);
CREATE INDEX idx_orders_session ON orders(session_id);
CREATE INDEX idx_orders_lounge ON orders(lounge_table_id, status);
CREATE INDEX idx_orders_customer ON orders(customer_id);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL,
  note TEXT,
  voided INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_order_items_order ON order_items(order_id);

CREATE TABLE order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL,
  at INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id)
);
CREATE INDEX idx_order_events_order ON order_events(order_id);
`,
};
