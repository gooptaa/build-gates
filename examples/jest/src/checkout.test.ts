import { checkout, release } from './checkout.ts';

// build-gates/jest compiles the code under test for BUILD_GATES_TARGET, the
// same as a build for that target.
const target = process.env.BUILD_GATES_TARGET;

test('the checkout flow matches the target', () => {
  expect(release).toBe(target);
  expect(checkout()).toBe(target === 'E3' ? 'new checkout' : 'classic checkout');
});
