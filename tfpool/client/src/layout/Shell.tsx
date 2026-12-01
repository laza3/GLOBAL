import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Ellipsis, LogOut, Moon, Sun, WifiOff } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '@/auth/AuthContext';
import { usePublicInfo } from '@/pages/Auth';
import { useRealtime } from '@/lib/realtime';
import { Button, Modal } from '@/components/ui';
import { cap, fmtDateLong, initials, relTime } from '@/lib/format';
import { NAV, type NavItem } from './nav';
import { useBadgeCounts } from './badges';

export function useTheme() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('tfpool.theme', theme);
    } catch {
      /* stockage indisponible : thème non mémorisé */
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0a0e15' : '#eceff4');
  }, [theme]);
  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) };
}

export function BrandLogo({ size = 46, className }: { size?: number; className?: string }) {
  const { me } = useAuth();
  const src = me?.logoFile ? `/api/brand/logo?v=${encodeURIComponent(me.logoFile)}` : '/brand/logo.jpg';
  return <img src={src} alt="Logo TF POOL" width={size} height={size} className={clsx('sb-logo', className)} style={{ width: size, height: size }} />;
}

function LivePill() {
  const { status, online, lastEventAt } = useRealtime();
  const live = online && status === 'live';
  const wait = online && status === 'connecting';
  return (
    <span className="live-pill" title={lastEventAt ? `Dernière mise à jour : ${relTime(lastEventAt)}` : 'Synchronisation en temps réel'}>
      <i className={clsx('live-dot', !live && !wait && 'off', wait && 'wait')} />
      <span className="live-text">{live ? 'En direct' : wait ? 'Connexion…' : 'Hors ligne'}</span>
    </span>
  );
}

export function Shell() {
  const { me, can, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const { online, status } = useRealtime();
  const loc = useLocation();
  const [more, setMore] = useState(false);
  const counts = useBadgeCounts();

  const info = usePublicInfo();
  const items = useMemo(() => NAV.filter((n) => n.ready && can(...n.perms)), [can]);
  const groups = useMemo(() => (['Exploitation', 'Gestion', 'Administration'] as const).map((g) => ({ g, items: items.filter((i) => i.group === g) })).filter((x) => x.items.length), [items]);
  const current = items.find((i) => (i.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(i.to)));

  const mobileItems = items.filter((i) => i.mobile).sort((a, b) => a.mobile! - b.mobile!).slice(0, items.length > 5 ? 4 : 5);
  const overflow = items.filter((i) => !mobileItems.includes(i));

  useEffect(() => setMore(false), [loc.pathname]);

  if (!me) return null;
  const down = !online || status === 'offline';

  return (
    <div className="shell">
      <aside className="sidebar glass" aria-label="Navigation principale">
        <div className="sb-brand">
          <BrandLogo />
          <div className="sb-text">
            <div className="sb-name">{me.business.name}</div>
            <div className="sb-tag">{me.business.tagline || 'Gestion'}</div>
          </div>
        </div>
        <nav className="sb-nav">
          {groups.map(({ g, items: its }) => (
            <div key={g}>
              <div className="sb-group">{g}</div>
              {its.map((n) => (
                <SideLink key={n.to} n={n} count={counts[n.to]} />
              ))}
            </div>
          ))}
        </nav>
        <div className="sb-foot">
          {info.data?.version && <div className="faint" style={{ fontSize: 11.5, padding: '0 6px 8px', letterSpacing: '0.02em' }}>TF POOL · version {info.data.version}</div>}
          <div className="user-card">
            <div className="avatar brand">{initials(me.user.displayName)}</div>
            <div className="u-text grow">
              <div className="u-name ellipsis">{me.user.displayName}</div>
              <div className="u-role ellipsis">{me.user.roleName}</div>
            </div>
            <Button variant="ghost" size="sm" icon onClick={() => void logout()} title="Se déconnecter" aria-label="Se déconnecter">
              <LogOut size={17} />
            </Button>
          </div>
        </div>
      </aside>

      <div className="main">
        {down && (
          <div className="offline-banner" role="alert">
            <WifiOff size={16} />
            {online ? 'Connexion au serveur perdue — reconnexion automatique…' : 'Pas de connexion réseau.'} Les actions sont bloquées tant que le lien n’est pas rétabli ; rien n’est enregistré à votre insu.
          </div>
        )}
        <header className="topbar glass">
          <div>
            <div className="tb-title">{current?.label ?? 'TF POOL'}</div>
            <div className="tb-crumb">{cap(fmtDateLong(Date.now()))}</div>
          </div>
          <div className="tb-actions">
            <LivePill />
            <Button variant="ghost" icon onClick={toggle} title={theme === 'dark' ? 'Thème clair' : 'Thème sombre'} aria-label="Changer de thème">
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </Button>
            <Button className="mobile-only-logout" variant="ghost" icon onClick={() => void logout()} aria-label="Se déconnecter">
              <LogOut size={18} />
            </Button>
          </div>
        </header>
        <main className="content" key={loc.pathname}>
          <Outlet />
        </main>
      </div>

      <nav className="bottom-nav glass" aria-label="Navigation mobile">
        {mobileItems.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => clsx('bn-item', isActive && 'active')}>
            <n.icon size={22} />
            <span>{n.label.split(' ')[0]}</span>
            {counts[n.to] ? <i className="badge-dot">{counts[n.to]}</i> : null}
          </NavLink>
        ))}
        {overflow.length > 0 && (
          <button className={clsx('bn-item', overflow.some((o) => current === o) && 'active')} onClick={() => setMore(true)}>
            <Ellipsis size={22} />
            <span>Plus</span>
          </button>
        )}
      </nav>

      <Modal open={more} onClose={() => setMore(false)} title="Plus de rubriques">
        <div className="more-sheet">
          {overflow.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => clsx('more-item', isActive && 'active')}>
              <n.icon size={24} />
              {n.label}
            </NavLink>
          ))}
        </div>
        <div className="row between mt-16">
          <div className="muted">
            {me.user.displayName} · {me.user.roleName}
          </div>
          <Button variant="ghost" size="sm" onClick={() => void logout()}>
            <LogOut size={16} /> Déconnexion
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function SideLink({ n, count }: { n: NavItem; count?: number }) {
  return (
    <NavLink to={n.to} end={n.to === '/'} className={({ isActive }) => clsx('nav-item', isActive && 'active')} title={n.label}>
      <n.icon size={20} />
      <span className="lbl">{n.label}</span>
      {count ? <span className="count">{count}</span> : null}
    </NavLink>
  );
}
