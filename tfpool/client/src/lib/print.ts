import { api } from '@/api/client';
import type { InvoiceDto } from '@/api/types';

export interface TicketData {
  business: { name: string; tagline: string; address: string; phone: string };
  ticket: { header: string; footer: string; paperWidth: 58 | 80; showLogo: boolean; showStaff: boolean; showPhone: boolean };
  logoFile: string | null;
  invoice: InvoiceDto;
  printedAt: number;
}

export const PRINT_EVENT = 'tf:print';

/** Charge les données du ticket puis demande l'impression (composant <PrintHost/> monté dans l'application). */
export async function printInvoiceTicket(invoiceId: number): Promise<void> {
  const data = await api.get<TicketData>(`/invoices/${invoiceId}/ticket`);
  window.dispatchEvent(new CustomEvent<TicketData>(PRINT_EVENT, { detail: data }));
}

/** Données du ticket CUISINE : seulement les plats, sans prix. */
export interface KitchenTicketData {
  business: { name: string };
  ticket: { paperWidth: 58 | 80 };
  order: { id: number; number: string; place: string; customerName: string | null; createdAt: number; note: string | null; createdBy: string | null };
  items: { name: string; qty: number; note: string | null }[];
  printedAt: number;
}

export const PRINT_KITCHEN_EVENT = 'tf:print-kitchen';

/** Imprime le ticket de cuisine d'une commande (`itemIds` : seulement les articles ajoutés après coup). */
export async function printKitchenTicket(orderId: number, itemIds?: number[] | null): Promise<void> {
  const data = await api.get<KitchenTicketData>(`/orders/${orderId}/kitchen-ticket${itemIds?.length ? `?items=${itemIds.join(',')}` : ''}`);
  window.dispatchEvent(new CustomEvent<KitchenTicketData>(PRINT_KITCHEN_EVENT, { detail: data }));
}
