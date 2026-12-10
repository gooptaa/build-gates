// The same as lib/effect.js, in a package that declares "sideEffects": false.
console.log('side-effects-false: module loaded');

export function flaggedFeature() {
  return 'CASE_SIDE_EFFECTS_FALSE';
}
