// Modules that do not use Build Gates pass straight to the next transformer.
const total = (prices: number[]): number => prices.reduce((sum, price) => sum + price, 0);

test('a module that does not use Build Gates', () => {
  expect(total([2, 3])).toBe(5);
});
