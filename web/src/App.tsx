import { lazy, onCleanup, onMount, Show, Suspense } from 'solid-js';
import { Workbench } from './components/Workbench';
import { IS_HOSTED_BUILD, isMockMode } from './lib/api';
import { disconnectEventStream, loadInitialData } from './store/harborStore';

const HostedLanding =
  import.meta.env.VITE_HOSTED === '1'
    ? lazy(() =>
        import('./components/HostedLanding').then((m) => ({
          default: m.HostedLanding,
        })),
      )
    : () => null;

export function App() {
  onMount(() => {
    void loadInitialData();
    window.addEventListener('beforeunload', disconnectEventStream);
    onCleanup(() => {
      window.removeEventListener('beforeunload', disconnectEventStream);
      disconnectEventStream();
    });
  });

  return (
    <Show when={IS_HOSTED_BUILD && isMockMode()} fallback={<Workbench />}>
      <Suspense fallback={<Workbench />}>
        <HostedLanding />
      </Suspense>
    </Show>
  );
}

export default App;
