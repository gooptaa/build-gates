import { env } from 'build-gates/compile-time';

export function checkout() {
  if (env('E3')) {
    return 'new checkout';
  }
  return 'classic checkout';
}

export const release = env('E0') ? 'E0' : env('E1') ? 'E1' : env('E2') ? 'E2' : 'E3';
