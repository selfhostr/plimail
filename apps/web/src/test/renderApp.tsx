import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { makeRouter, preloadScreens } from '../app/router.tsx';
import { resetBackground } from '../settings/background.ts';

/** Renders the app at `path` and waits for the first page to show. */
export async function renderApp(path = '/mail') {
  // The screens other than mail are chunks the route loads first: the first import of one in a test file
  // transforms its whole module graph, which can outlast the wait below on a busy runner.
  await preloadScreens();
  // Each render is a first visit: the settings open over the mail unless a view was seen in this one.
  resetBackground();
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('main', { hidden: true });
  return { ...view, router, queryClient };
}
