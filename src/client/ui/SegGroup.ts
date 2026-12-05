import { h } from '../react.ts';
import { S } from '../styles.ts';
export function segGroup(children: unknown[]): unknown { return h('div', { style: S.segGroup }, ...children); }
