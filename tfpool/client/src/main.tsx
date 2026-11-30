import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/inter/index.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/layout.css';
import './styles/print.css';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import { ToastProvider } from './components/toast';
import { ApiError } from './api/client';

// IMPORTANT (fiabilité) : par défaut TanStack Query met les ACTIONS en pause hors ligne puis les exécute au retour du réseau.
// Ici c'est interdit : une action refusée hors ligne doit échouer tout de suite avec un message clair, jamais s'exécuter plus tard
// à l'insu de l'employé (ex. démarrer une session, encaisser). Les paiements restent de toute façon protégés par leur clé d'idempotence.
const queryClient = new QueryClient({
  defaultOptions: {
    mutations: { networkMode: 'always', retry: false },
    queries: {
      networkMode: 'always',
      staleTime: 10_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

// Service worker : uniquement en production (en dev il gênerait le rechargement à chaud).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* PWA non disponible (ex. HTTP non sécurisé hors localhost) : l'application reste utilisable */
    });
  });
}
