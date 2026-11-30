import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './ui';

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (offset: number) => void }) {
  if (total <= limit) return total ? <div className="pager"><span>{total} résultat{total > 1 ? 's' : ''}</span></div> : null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <div className="pager">
      <span>
        {offset + 1}–{Math.min(offset + limit, total)} sur {total}
      </span>
      <div className="row gap-8">
        <Button size="sm" variant="ghost" icon disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))} aria-label="Page précédente">
          <ChevronLeft size={16} />
        </Button>
        <span>
          {page} / {pages}
        </span>
        <Button size="sm" variant="ghost" icon disabled={offset + limit >= total} onClick={() => onChange(offset + limit)} aria-label="Page suivante">
          <ChevronRight size={16} />
        </Button>
      </div>
    </div>
  );
}
