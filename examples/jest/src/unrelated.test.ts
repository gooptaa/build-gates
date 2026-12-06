// Modules that do not import build-gates/compile-time pass straight to the
// next transformer, even when they mention it, as this comment does.
const total = (prices: number[]): number => prices.reduce((sum, price) => sum + price, 0);

test('a module that does not use Build Gates', () => {
  expect(total([2, 3])).toBe(5);
});
