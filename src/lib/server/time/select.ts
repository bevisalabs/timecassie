/**
 * Agreement of independent sources. Each source gives an interval that contains the true
 * offset if the source is honest. With at least `min` operators, the result is the range
 * [low, high] of points covered by at least `min` of their intervals: the intersection step
 * of NTP's clock selection (RFC 5905 section 11.2.1), here without tolerating fewer.
 */
export interface Interval {
	operator: string;
	low: number;
	high: number;
}

export function agreement(intervals: readonly Interval[], min: number): { low: number; high: number; operators: number } | null {
	// One interval per operator: the narrowest it gave, so one operator never counts twice.
	const best = new Map<string, Interval>();
	for (const i of intervals) {
		if (!(i.low <= i.high)) continue;
		const seen = best.get(i.operator);
		if (!seen || i.high - i.low < seen.high - seen.low) best.set(i.operator, i);
	}
	const list = [...best.values()];
	if (list.length < min) return null;
	const covering = (x: number) => list.filter((i) => i.low <= x && x <= i.high).length;
	const low = list.map((i) => i.low).sort((a, b) => a - b).find((x) => covering(x) >= min);
	const high = list.map((i) => i.high).sort((a, b) => b - a).find((x) => covering(x) >= min);
	if (low === undefined || high === undefined || low > high) return null;
	return { low, high, operators: list.filter((i) => i.low <= high && i.high >= low).length };
}
