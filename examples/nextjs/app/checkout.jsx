'use client';

import { env } from 'build-gates/compile-time';
import { useState } from 'react';

export function Checkout() {
  const [count, setCount] = useState(0);
  const add = () => setCount(count + 1);
  if (env('qa')) return <button onClick={add}>New checkout: {count}</button>;
  return <button onClick={add}>Classic checkout: {count}</button>;
}
