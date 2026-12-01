import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PRINT_EVENT, PRINT_KITCHEN_EVENT, type KitchenTicketData, type TicketData } from '@/lib/print';
import { fmtAr, fmtDateTime, fmtTime } from '@/lib/format';

type Job = { kind: 'invoice'; d: TicketData } | { kind: 'kitchen'; d: KitchenTicketData };

/** Zone d'impression : invisible à l'écran, seule visible à l'impression (voir print.css). 58 ou 80 mm. Ticket client ou ticket cuisine. */
export function PrintHost() {
  const [job, setJob] = useState<Job | null>(null);

  useEffect(() => {
    const inv = (e: Event) => setJob({ kind: 'invoice', d: (e as CustomEvent<TicketData>).detail });
    const kit = (e: Event) => setJob({ kind: 'kitchen', d: (e as CustomEvent<KitchenTicketData>).detail });
    window.addEventListener(PRINT_EVENT, inv);
    window.addEventListener(PRINT_KITCHEN_EVENT, kit);
    return () => {
      window.removeEventListener(PRINT_EVENT, inv);
      window.removeEventListener(PRINT_KITCHEN_EVENT, kit);
    };
  }, []);

  useEffect(() => {
    if (!job) return;
    const clear = () => setJob(null);
    window.addEventListener('afterprint', clear, { once: true });
    const t = setTimeout(() => window.print(), 120); // laisse le temps au logo de se charger
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', clear);
    };
  }, [job]);

  if (!job) return null;
  return createPortal(job.kind === 'invoice' ? <Ticket d={job.d} /> : <KitchenTicket d={job.d} />, document.body);
}

/** Ticket cuisine : gros caractères, aucun prix — le lieu, l'heure, les plats et leurs remarques. */
export function KitchenTicket({ d }: { d: KitchenTicketData }) {
  const { order, items, ticket } = d;
  return (
    <div id="print-root" className={`ticket kitchen w${ticket.paperWidth}`}>
      <div className="k-title">CUISINE</div>
      <div className="k-place">{order.place}</div>
      <div className="t-row"><span>{order.number}</span><b>{fmtTime(order.createdAt)}</b></div>
      {order.customerName && <div className="t-row"><span>Client</span><span>{order.customerName}</span></div>}
      <hr />
      {items.map((i, idx) => (
        <div key={idx}>
          <div className="k-item"><span className="k-qty">{i.qty} ×</span><span>{i.name}</span></div>
          {i.note && <div className="k-note">→ {i.note}</div>}
        </div>
      ))}
      <hr />
      {order.note && <div className="k-note" style={{ marginLeft: 0 }}>Remarque : {order.note}</div>}
      <div className="t-row" style={{ fontSize: 10 }}><span>{order.createdBy ? `Pris par ${order.createdBy}` : ''}</span><span>Imprimé {fmtTime(d.printedAt)}</span></div>
    </div>
  );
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
