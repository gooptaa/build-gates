import { expect, test } from 'vitest';

import { checkout, release } from './checkout.js';

// Vitest runs the Vite plugins from vite.config.js, so the code under test is
// compiled for BUILD_GATES_TARGET, the same as a build for that target.
const target = process.env.BUILD_GATES_TARGET;

test('the checkout flow matches the target', () => {
  expect(release).toBe(target);
  expect(checkout()).toBe(target === 'E3' ? 'new checkout' : 'classic checkout');
});
