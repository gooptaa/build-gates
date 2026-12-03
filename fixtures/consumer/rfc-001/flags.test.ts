import { marker } from './flags.ts';

test('uses the selected build target', () => {
  expect(marker).toBe(process.env.EXPECT_MARKER);
});
