import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { errorMessage } from '../lib/api';

export function RouteError({ error }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-title">Something went wrong</p>
      <p className="muted">{errorMessage(error, 'This page couldn’t be loaded.')}</p>
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary" onClick={() => router.invalidate()}>
          Try again
        </button>
        <Link to="/" search={{}} className="btn">
          Go to Library
        </Link>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-title">Nothing here</p>
      <p className="muted">This page doesn’t exist, or the book was removed.</p>
      <Link to="/" search={{}} className="btn btn-primary">
        Go to Library
      </Link>
    </div>
  );
}
