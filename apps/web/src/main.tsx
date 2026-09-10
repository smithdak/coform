import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { App } from './App';
import './styles.css';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: false, refetchOnWindowFocus: true },
  },
});

const rootRoute = createRootRoute();
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (search: Record<string, unknown>) => ({
    engagement: typeof search.engagement === 'string' ? search.engagement : '',
    channel: typeof search.channel === 'string' ? search.channel : '',
    view: ['conversation', 'board', 'documents', 'overview', 'code', 'releases', 'inbox', 'work'].includes(String(search.view))
      ? (search.view as 'conversation' | 'board' | 'documents' | 'overview' | 'code' | 'releases' | 'inbox' | 'work')
      : 'overview' as const,
  }),
  component: App,
});
const router = createRouter({ routeTree: rootRoute.addChildren([indexRoute]) });

declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}

const root = document.getElementById('root');
if (!root) throw new Error('The application root is missing.');
createRoot(root).render(
  <StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>,
);
