import { useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { Tabs } from '@/components/ui';
import { TariffsSection } from './Tariffs';
import { BusinessSection, CashSection, BackupSection, LoyaltySection, OperationsSection, TablesSection, TicketSection } from './Sections';
import '@/styles/settings.css';

type Section = 'etablissement' | 'tarifs' | 'tables' | 'caisse' | 'exploitation' | 'fidelite' | 'tickets' | 'sauvegardes';

export default function SettingsPage() {
  const { can } = useAuth();
  const sections = [
    can('settings.view', 'settings.manage') && { value: 'etablissement' as Section, label: 'Établissement' },
    can('tariffs.view', 'tariffs.manage') && { value: 'tarifs' as Section, label: 'Tarifs' },
    can('tables.manage', 'settings.view') && { value: 'tables' as Section, label: 'Tables' },
    can('settings.view', 'settings.manage') && { value: 'caisse' as Section, label: 'Caisse' },
    can('settings.view', 'settings.manage') && { value: 'exploitation' as Section, label: 'Commandes & réservations' },
    can('settings.view', 'settings.manage', 'loyalty.manage') && { value: 'fidelite' as Section, label: 'Fidélité' },
    can('settings.view', 'settings.manage') && { value: 'tickets' as Section, label: 'Tickets' },
    can('backup.manage') && { value: 'sauvegardes' as Section, label: 'Sauvegardes' },
  ].filter(Boolean) as { value: Section; label: string }[];
  const [tab, setTab] = useState<Section>(sections[0]?.value ?? 'etablissement');
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Paramètres</h1>
          <p>Tarifs, tables, caisse et informations de TF POOL — modifiables sans toucher au code. Chaque changement est journalisé.</p>
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={sections} />
      {tab === 'etablissement' && <BusinessSection />}
      {tab === 'tarifs' && <TariffsSection />}
      {tab === 'tables' && <TablesSection />}
      {tab === 'caisse' && <CashSection />}
      {tab === 'exploitation' && <OperationsSection />}
      {tab === 'fidelite' && <LoyaltySection />}
      {tab === 'tickets' && <TicketSection />}
      {tab === 'sauvegardes' && <BackupSection />}
    </div>
  );
}
