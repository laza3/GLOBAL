import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PRINT_EVENT, type TicketData } from '@/lib/print';
import { fmtAr, fmtDateTime } from '@/lib/format';

/** Zone d'impression : invisible à l'écran, seule visible à l'impression (voir print.css). 58 ou 80 mm. */
export function PrintHost() {
  const [data, setData] = useState<TicketData | null>(null);

  useEffect(() => {
    const on = (e: Event) => setData((e as CustomEvent<TicketData>).detail);
    window.addEventListener(PRINT_EVENT, on);
    return () => window.removeEventListener(PRINT_EVENT, on);
  }, []);

  useEffect(() => {
    if (!data) return;
    const clear = () => setData(null);
    window.addEventListener('afterprint', clear, { once: true });
    const t = setTimeout(() => window.print(), 120); // laisse le temps au logo de se charger
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', clear);
    };
  }, [data]);

  if (!data) return null;
  return createPortal(<Ticket d={data} />, document.body);
}

export function Ticket({ d, preview }: { d: TicketData; preview?: boolean }) {
  const { business, ticket, invoice: inv } = d;
  const cashiers = [...new Set(inv.payments.map((p) => p.user))];
  const logo = d.logoFile ? `/api/brand/logo?v=${encodeURIComponent(d.logoFile)}` : '/brand/logo.jpg';
  return (
    <div id={preview ? undefined : 'print-root'} className={`ticket w${ticket.paperWidth}`}>
      {ticket.showLogo && <img className="t-logo" src={logo} alt="" />}
      <div className="t-name">{business.name}</div>
      {business.tagline && <div className="t-center">{business.tagline}</div>}
      {business.address && <div className="t-center">{business.address}</div>}
      {ticket.showPhone && business.phone && <div className="t-center">Tél. {business.phone}</div>}
      {ticket.header && <div className="t-center t-pre">{ticket.header}</div>}
      <hr />
      <div className="t-row"><span>Ticket</span><b>{inv.number}</b></div>
      <div className="t-row"><span>Date</span><span>{fmtDateTime(inv.issuedAt)}</span></div>
      {inv.tableName && <div className="t-row"><span>Table</span><span>{inv.tableName}</span></div>}
      {inv.customerName && <div className="t-row"><span>Client</span><span>{inv.customerName}</span></div>}
      {ticket.showStaff && cashiers.length > 0 && <div className="t-row"><span>Servi par</span><span>{cashiers.join(', ')}</span></div>}
      <hr />
      {inv.lines.map((l) => (
        <div key={l.id} className="t-line">
          <div>{l.label}</div>
          <div className="t-row">
            <span>{l.qty > 1 ? `${l.qty} × ${fmtAr(l.unitPrice, false)}` : ''}</span>
            <span>{fmtAr(l.total, false)}</span>
          </div>
        </div>
      ))}
      <hr />
      {inv.discountTotal !== 0 && <div className="t-row"><span>Sous-total</span><span>{fmtAr(inv.subtotal)}</span></div>}
      <div className="t-row t-total"><span>TOTAL</span><span>{fmtAr(inv.total)}</span></div>
      {inv.payments.map((p) => (
        <div key={p.id} className="t-row"><span>{p.kind === 'refund' ? 'Remboursé' : 'Payé'} · {p.method}</span><span>{p.kind === 'refund' ? '-' : ''}{fmtAr(p.amount)}</span></div>
      ))}
      {inv.payments.some((p) => p.changeGiven) && <div className="t-row"><span>Monnaie rendue</span><span>{fmtAr(inv.payments.reduce((a, p) => a + (p.changeGiven ?? 0), 0))}</span></div>}
      {inv.remaining > 0 && <div className="t-row t-total"><span>RESTE DÛ</span><span>{fmtAr(inv.remaining)}</span></div>}
      {ticket.footer && (<><hr /><div className="t-center t-pre">{ticket.footer}</div></>)}
    </div>
  );
}
