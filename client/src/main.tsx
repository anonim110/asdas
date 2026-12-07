import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { Toaster } from './components/Toaster';
import { primeAudioOnInteraction } from './lib/sound';
import './lib/enhance';
import './index.css';
import './store/theme'; // applies the saved theme + font size before first paint
import { applyPlatformClasses } from './lib/platform';
import { initNativeAuth } from './lib/nativeAuth';
import { restoreNativeSession } from './lib/nativeSession';
import { startNativeGlass } from './lib/nativeGlass';

applyPlatformClasses();
initNativeAuth();

primeAudioOnInteraction();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

// The mobile app restores its saved session from native storage first.
void restoreNativeSession().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
        <Toaster />
      </QueryClientProvider>
    </React.StrictMode>,
  );
  // iPhone app: real Liquid Glass for floating buttons.
  startNativeGlass();
});
