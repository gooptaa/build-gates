import { env } from 'build-gates/compile-time';

import { Checkout } from './checkout';

export default function Page() {
  return (
    <main>
      <h1>{env('qa') ? 'Shop (qa)' : 'Shop'}</h1>
      <Checkout />
    </main>
  );
}
