import { react } from './runtime.ts';

export function makeToggle(setValue: (next: boolean | ((prev: boolean) => boolean)) => void): () => void {
	return () => setValue((prev) => !prev);
}

const expandedKeys = new Set<string>();
const collapsedKeys = new Set<string>();

export function clearExpandedToolBlockKeysForTest(): void {
	expandedKeys.clear();
	collapsedKeys.clear();
}

export function expandToolBlockKeyForTest(key: string): void {
	expandedKeys.add(key);
	collapsedKeys.delete(key);
}

export function useToggle(initial = false, key?: string): [boolean, () => void] {
	const init = key ? (initial ? !collapsedKeys.has(key) : expandedKeys.has(key)) : initial;
	const [value, setValue] = react().useState<boolean>(init);
	return [value, () => setValue((prev) => {
		const next = !prev;
		if (key) {
			(next ? expandedKeys : collapsedKeys).add(key);
			(next ? collapsedKeys : expandedKeys).delete(key);
		}
		return next;
	})];
}
