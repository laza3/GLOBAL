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
