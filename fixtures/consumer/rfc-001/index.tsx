import { env } from 'build-gates/compile-time';
import { marker } from './flags.ts';

type Props = { value: string };

function render(component: (props: Props) => string, props: Props) {
  return component(props);
}

function Marker({ value }: Props) {
  return value;
}

const tsxTarget = env('E2') ? 'E2' : 'E3';
console.log(<Marker value={marker === `marker-${tsxTarget}` ? marker : 'target-mismatch'} />);
