export type ReactApi = {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
	useState: <S>(initial: S | (() => S)) => [S, (next: S | ((prev: S) => S)) => void];
	useEffect: (setup: () => (() => void) | void, deps?: unknown[]) => void;
	useRef: <S>(initial: S) => { current: S };
	useMemo?: <S>(factory: () => S, deps?: unknown[]) => S;
};

export const R = require('react') as ReactApi;
export const { createElement: h, useState, useEffect, useRef } = R;
export const useMemo: <S>(factory: () => S, deps?: unknown[]) => S = typeof R.useMemo === 'function' ? R.useMemo : ((f) => f());
export const reactDom = require('react-dom') as { createPortal?: (node: unknown, container: unknown) => unknown };
