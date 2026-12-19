// SPDX-License-Identifier: AGPL-3.0-only
export const PRO_STATES = Object.freeze(['locked', 'checking', 'purchasing', 'pending', 'unlocked', 'unavailable']);
export const PRO_OWNERSHIPS = Object.freeze(['owned', 'absent', 'unknown']);
export const PRO_RECEIPT_KEYS = Object.freeze(['app', 'product', 'revision', 'state', 'ownership', 'message']);
export const PRO_ACTION_STATES = Object.freeze({purchase: 'purchasing', restore: 'checking', refresh: 'checking'});

export function createProState(app, product) {
	return Object.freeze({app, product, revision: -1, state: 'unavailable', ownership: 'unknown', message: ''});
}

export function reduceProState(current, receipt) {
	try {
		if (!receipt || typeof receipt !== 'object' || Reflect.ownKeys(receipt).length !== PRO_RECEIPT_KEYS.length) return current;
		const fields = Object.getOwnPropertyDescriptors(receipt);
		if (PRO_RECEIPT_KEYS.some(key => !fields[key] || !Object.hasOwn(fields[key], 'value'))) return current;
		const next = Object.fromEntries(PRO_RECEIPT_KEYS.map(key => [key, fields[key].value]));
		if (next.app !== current.app || next.product !== current.product ||
			!Number.isSafeInteger(next.revision) || next.revision < 0 || next.revision <= current.revision ||
			!PRO_STATES.includes(next.state) || !PRO_OWNERSHIPS.includes(next.ownership) || typeof next.message !== 'string' ||
			next.state === 'unlocked' && next.ownership !== 'owned' ||
			next.ownership === 'owned' && !['unlocked', 'checking'].includes(next.state)) return current;
		if (next.ownership === 'unknown' && current.ownership === 'owned') {
			next.ownership = 'owned';
			if (next.state !== 'checking') next.state = 'unlocked';
		} else if (next.ownership === 'unknown' && current.state === 'pending') next.state = 'pending';
		return Object.freeze(next);
	} catch (_) { return current; }
}

export function proStateUnlocked(value) { return value?.ownership === 'owned'; }
export function proStateWaits(value) { return ['checking', 'purchasing', 'pending'].includes(value?.state); }
export function canActProState(value, action) {
	return Object.hasOwn(PRO_ACTION_STATES, action) && !['checking', 'purchasing'].includes(value?.state) &&
		(action !== 'purchase' || !proStateUnlocked(value) && value?.state !== 'pending');
}
export function beginProAction(value, action) {
	if (!canActProState(value, action)) return value;
	return Object.freeze({...value, state: value.state === 'pending' ? 'pending' : PRO_ACTION_STATES[action]});
}

export function proStateSource() {
	const constants = {PRO_STATES, PRO_OWNERSHIPS, PRO_RECEIPT_KEYS, PRO_ACTION_STATES};
	const functions = [createProState, reduceProState, proStateUnlocked, proStateWaits, canActProState, beginProAction];
	return 'globalThis.RapierPro = (() => {' + Object.entries(constants).map(([name, value]) =>
		'const ' + name + ' = Object.freeze(' + JSON.stringify(value) + ');').join('') +
		functions.map(fn => fn.toString()).join('\n') + 'return Object.freeze({' +
		[...Object.keys(constants), ...functions.map(fn => fn.name)].join(',') + '});})();';
}
