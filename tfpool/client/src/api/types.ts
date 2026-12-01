import type { PricingConfig } from '@shared/pricing';

export type TableStatus = 'available' | 'occupied' | 'reserved' | 'maintenance';

export interface SessionDto {
  id: number;
  tableId: number;
  tableName?: string;
  status: 'active' | 'paused' | 'ended' | 'cancelled';
  customerId: number | null;
  customerName: string | null;
  playersCount: number;
  players: { id: number; customerId: number | null; name: string }[];
  startedAt: number;
  endedAt: number | null;
  pausedAt: number | null;
  pausedTotalMs: number;
  elapsedMs: number;
  planId: number | null;
  planName: string | null;
  pricing: PricingConfig;
  /** Mode de facturation (tarif demi-heure / heure non définie) ; null si le tarif n'a pas ce mode. */
  billingMode: 'block' | 'hourly' | null;
  amount: number;
  priceLabel: string;
  needsReview: boolean;
  priceOverridden: boolean;
  billedMinutes: number | null;
  finalAmount: number | null;
  computedAmount: number | null;
  reservationId: number | null;
  invoiceId: number | null;
  consumptions: number;
  note: string | null;
  startedBy: string | null;
  endedBy: string | null;
}

export interface TableDto {
  id: number;
  name: string;
  position: number;
  maintenance: boolean;
  maintenanceNote: string | null;
  defaultPlanId: number | null;
  status: TableStatus;
  nextReservation: { id: number; customerName: string; startAt: number; endAt: number; status: string; openEnded: boolean } | null;
  session: SessionDto | null;
}

export interface CustomerLite {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  loyaltyPoints: number;
}

export interface Plan {
  id: number;
  name: string;
  description: string | null;
  kind: 'standard' | 'special';
  isDefault: boolean;
  isActive: boolean;
  priority: number;
  tiers: { upTo: number; price: number }[];
  extraStepMinutes: number | null;
  extraStepPrice: number | null;
  repeatGrid: boolean;
  openTime: boolean;
  roundingMode: 'none' | 'up' | 'nearest' | 'down';
  roundingStepMinutes: number;
  graceMinutes: number;
  appliesTableIds: number[] | null;
  appliesDays: number[] | null;
  appliesFrom: string | null;
  appliesTo: string | null;
  validFrom: number | null;
  validUntil: number | null;
  version: number;
}

export interface Promotion {
  id: number;
  name: string;
  description: string | null;
  discountKind: 'percent' | 'fixed';
  value: number;
  scope: 'all' | 'billiard' | 'products';
  isActive: boolean;
  autoApply: boolean;
  validFrom: number | null;
  validUntil: number | null;
  appliesDays: number[] | null;
  appliesFrom: string | null;
  appliesTo: string | null;
  minAmount: number;
  applicableNow?: boolean;
}

export interface PaymentMethod {
  id: number;
  key: string;
  name: string;
  kind: 'cash' | 'mobile' | 'card' | 'other';
  requiresReference: boolean;
  isActive: boolean;
  position: number;
}

export interface InvoiceLine {
  id: number;
  kind: string;
  stream: string;
  label: string;
  qty: number;
  unitPrice: number;
  total: number;
  voided: boolean;
  voidReason: string | null;
  orderId: number | null;
  productId: number | null;
}

export interface PaymentDto {
  id: number;
  invoiceId: number;
  invoiceNumber: string;
  kind: 'payment' | 'refund';
  amount: number;
  status: 'valid' | 'voided';
  method: string;
  methodId: number;
  methodKind: string;
  tendered: number | null;
  changeGiven: number | null;
  reference: string | null;
  reason: string | null;
  refundOf: number | null;
  customerName: string | null;
  at: number;
  user: string;
  userId: number;
  voidedAt: number | null;
  voidedBy: string | null;
  voidReason: string | null;
  cashSessionId: number | null;
  businessDate: string;
}

export interface InvoiceDto {
  id: number;
  number: string;
  kind: 'session' | 'order' | 'tournament' | 'manual';
  status: 'open' | 'paid' | 'void';
  customerId: number | null;
  customerName: string | null;
  tableId: number | null;
  tableName: string | null;
  subtotal: number;
  discountTotal: number;
  total: number;
  paidAmount: number;
  remaining: number;
  issuedAt: number;
  closedAt: number | null;
  voidReason: string | null;
  note: string | null;
  sessionId: number | null;
  needsReview: boolean;
  pointsEarned: number;
  lines: InvoiceLine[];
  payments: PaymentDto[];
}

export interface InvoiceListItem {
  id: number;
  number: string;
  kind: string;
  status: 'open' | 'paid' | 'void';
  customerName: string | null;
  tableName: string | null;
  total: number;
  paidAmount: number;
  remaining: number;
  issuedAt: number;
  needsReview: boolean;
}

export interface MethodTotal {
  methodId: number;
  name: string;
  kind: string;
  payments: number;
  refunds: number;
  net: number;
  count: number;
}

export interface RegisterDto {
  id: number;
  status: 'open' | 'closed';
  openedAt: number;
  openedBy: string | null;
  openingFloat: number;
  openingNote: string | null;
  closedAt: number | null;
  closedBy: string | null;
  expectedCash: number | null;
  countedCash: number | null;
  difference: number | null;
  closingNote: string | null;
}

export interface RegisterState {
  open: (RegisterDto & {
    totals: { byMethod: MethodTotal[]; cashNet: number; movementsIn: number; movementsOut: number; expectedCash: number; totalCollected: number; openingFloat: number };
    movements: { id: number; kind: 'in' | 'out'; amount: number; reason: string; at: number; user: string }[];
  }) | null;
  defaultFloat: number;
  lastClosed: RegisterDto | null;
  requireOpenRegister: boolean;
}

export interface Paged<T> {
  total: number;
  items: T[];
}

export interface Category {
  id: number;
  name: string;
  kind: 'drink' | 'food' | 'other';
  position: number;
  isActive: boolean;
  productCount: number;
}

export interface Product {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  categoryKind: 'drink' | 'food' | 'other';
  kind: 'item' | 'ingredient';
  sku: string | null;
  unit: string;
  salePrice: number;
  purchasePrice: number | null;
  recipeCost: number | null;
  trackStock: boolean;
  stockQty: number;
  lowStockThreshold: number;
  isLow: boolean;
  available: number | null;
  supplierId: number | null;
  supplierName: string | null;
  isActive: boolean;
  notes: string | null;
  components: { componentId: number; name: string; qty: number; unit: string; purchasePrice: number | null }[];
  /** Au moins un ingrédient de la recette n'a pas de prix : le coût affiché est incomplet. */
  missingPrice: boolean;
}

export interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  productCount: number;
}

export type OrderStatus = 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';

export interface OrderDto {
  id: number;
  number: string;
  status: OrderStatus;
  tableId: number | null;
  tableName: string | null;
  loungeTableId: number | null;
  loungeTableName: string | null;
  sessionId: number | null;
  customerId: number | null;
  customerName: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  billingMode: 'session' | 'tab' | 'separate';
  note: string | null;
  total: number;
  createdAt: number;
  updatedAt: number;
  servedAt: number | null;
  cancelledAt: number | null;
  cancelReason: string | null;
  createdBy: string | null;
  items: { id: number; productId: number; name: string; qty: number; unitPrice: number; lineTotal: number; note: string | null; voided: boolean; stream: 'drink' | 'food' | 'other' }[];
}

export interface LoungeTable {
  id: number;
  name: string;
  seats: number;
  position: number;
  status: 'free' | 'occupied';
  tab: { invoiceId: number; number: string; total: number; paid: number; remaining: number; since: number; customerName: string | null } | null;
  ordersActive: number;
  ordersReady: number;
  oldestActiveOrderAt: number | null;
}

export interface StockMovement {
  id: number;
  productId: number;
  productName: string;
  unit: string;
  type: string;
  typeLabel: string;
  qty: number;
  balanceAfter: number;
  unitCost: number | null;
  supplierName: string | null;
  note: string | null;
  at: number;
  user: string | null;
}
