import { useMutation } from '@tanstack/react-query';
import type { OneTimeCode } from '@carrel/shared';
import { api, errorMessage } from '../lib/api';
import { CodeBox } from './CodeBox';

/** A link and the code in it, for someone else. Both are shown once. */
export function CodeToPassOn({ made }: { made: OneTimeCode }) {
  return (
    <div className="flex flex-col gap-4">
      <div data-testid="made-link">
        <p className="mb-1 text-label text-text-muted">Link</p>
        <CodeBox code={made.link} label="the link" />
      </div>
      <div data-testid="made-code">
        <p className="mb-1 text-label text-text-muted">Code</p>
        <CodeBox code={made.code} label="the code" />
      </div>
    </div>
  );
}

/** A code for signing in on another device of one's own, made when it's asked for. */
export function DeviceCode() {
  const make = useMutation({ mutationFn: () => api.codeForDevice() });
  const made = make.data;
  return (
    <div className="flex flex-col items-start gap-2" aria-live="polite">
      {made && (
        <>
          <div className="w-full" data-testid="device-code">
            <CodeBox code={made.code} label="the code" />
          </div>
          <p className="text-caption text-text-muted">
            It works once, for 15 minutes, while this device is signed in. Don’t pass it on: it
            opens your library.
          </p>
        </>
      )}
      {make.isError && (
        <p className="text-caption text-danger" role="alert">
          {errorMessage(make.error)}
        </p>
      )}
      <button
        type="button"
        className={made ? 'btn btn-sm btn-text -ml-3' : 'btn btn-sm'}
        onClick={() => make.mutate()}
        disabled={make.isPending}
        data-testid="make-device-code"
      >
        {made ? 'Make another' : 'Make a code'}
      </button>
    </div>
  );
}
