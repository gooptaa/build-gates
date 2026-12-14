import { env } from 'build-gates/compile-time';

// E3 is a group: true in the E3-A and E3-B builds.
export function checkout() {
  if (env('E3')) {
    return 'new checkout';
  }
  return 'classic checkout';
}

// A group and an environment together: the E3 builds, and QA to try it first.
export const search = env('E3', 'QA') ? 'new search' : 'old search';

// TEST is DEV and QA.
export const data = env('TEST') ? 'test data' : 'live data';

export const release = env('DEV') ? 'DEV' : env('QA') ? 'QA' : env('E3-A') ? 'E3-A' : 'E3-B';
