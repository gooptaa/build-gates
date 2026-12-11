import { env } from 'build-gates/compile-time';
import { label } from 'gated-shared';

// Exposed as remote/widget. details.js loads as a separate chunk.
export async function widget() {
  const { details } = await import('./details.js');
  return {
    remote: env('E3') ? 'remote-E3-only' : 'remote-E2-only',
    chunk: details(),
    remoteShared: label(),
  };
}
