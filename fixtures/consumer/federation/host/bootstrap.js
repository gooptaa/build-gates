import { env } from 'build-gates/compile-time';
import { label } from 'gated-shared';
import { widget } from 'remote/widget';

const host = env('E3') ? 'host-E3-only' : 'host-E2-only';
console.log(JSON.stringify({ host, hostShared: label(), ...(await widget()) }));
