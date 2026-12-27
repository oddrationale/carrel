import { Link, useRouter } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import AskCarrel from '../components/AskCarrel';
import { EmptyState, PageLoading } from '../components/ui';
import { useOwnAgent } from '../lib/ask';

/** Ask Carrel as a page of its own, on a narrow window. (On a wide one it is a panel: AppShell.) */
export function AskPage() {
  const router = useRouter();
  const agent = useOwnAgent();
  const back = () =>
    window.history.length > 1 ? router.history.back() : router.navigate({ to: '/', search: {} });
  if (!agent) return <PageLoading />;
  if (!agent.on)
    return (
      <EmptyState
        title="Ask Carrel is off"
        action={
          <Link to="/settings" className="btn btn-primary">
            Go to Settings
          </Link>
        }
      />
    );
  return (
    <main className="safe-x flex h-dvh flex-col bg-bg pt-[var(--safe-top)]">
      <AskCarrel
        heading="h1"
        before={
          <button type="button" className="iconbtn" aria-label="Back" onClick={back}>
            <ChevronLeft size={24} />
          </button>
        }
      />
    </main>
  );
}
