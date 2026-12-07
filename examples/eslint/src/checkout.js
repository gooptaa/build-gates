import { env } from 'build-gates/compile-time';

export function checkout(order) {
  if (env('DEV', 'QA')) {
    // Only DEV and QA builds contain this branch, so a gate inside it may
    // narrow to one of them, but naming STAGING here would always be false.
    const trace = env('DEV') ? 'verbose' : 'summary';
    return { order, flow: 'new checkout', trace };
  }
  return { order, flow: 'classic checkout' };
}
