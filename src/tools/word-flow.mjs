// SPDX-License-Identifier: AGPL-3.0-only
const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/, SHOWN = /^(textContent|innerText|ariaLabel|title|placeholder|label|heading|caption|message|hint)$/, WALKS = /^(map|forEach|flatMap|filter|some|every|find)$/;

export function wordFlowBase(tree, {nameOf, children, labels, looks, reads}) {
	const parents = new Map(), scopes = new Map(), bindings = new Map(), fate = new Map();
	const bind = (scope, id, extra) => { let held = scope.get(id.name); if (!held) scope.set(id.name, held = {refs: [], key: false, shown: false}); return Object.assign(held, extra); };
	const pattern = (node, found = []) => {
		if (!node) return found;
		if (node.type === 'Identifier') found.push(node);
		else if (node.type === 'AssignmentPattern') pattern(node.left, found);
		else if (node.type === 'RestElement') pattern(node.argument, found);
		else if (node.type === 'ArrayPattern') node.elements.forEach(item => pattern(item, found));
		else if (node.type === 'ObjectPattern') node.properties.forEach(item => pattern(item.type === 'Property' ? item.value : item, found));
		return found;
	};
	const declare = (node, block, whole) => {
		if (FUNCTION.test(node.type)) {
			if (node.type === 'FunctionDeclaration' && node.id) bind(block, node.id, {fn: node});
			const own = new Map();
			scopes.set(node, own);
			if (node.type === 'FunctionExpression' && node.id) bind(own, node.id, {fn: node});
			node.params.forEach(item => pattern(item).forEach(id => bind(own, id)));
			block = whole = own;
		} else if (/^(BlockStatement|For\w*Statement|SwitchStatement|CatchClause|Program|StaticBlock)$/.test(node.type)) {
			scopes.set(node, block = new Map());
			whole ||= block;
			if (node.type === 'CatchClause') pattern(node.param).forEach(id => bind(block, id));
		} else if (node.type === 'VariableDeclaration') for (const item of node.declarations) pattern(item.id).forEach(id => bind(node.kind === 'var' ? whole : block, id,
			item.init && item.id === id ? FUNCTION.test(item.init.type) ? {fn: item.init} : {init: item.init} : {}));
		else if (node.type === 'ClassDeclaration' && node.id) bind(block, node.id);
		for (const item of children(node)) { parents.set(item, node); declare(item, block, whole); }
	};
	declare(tree, null, null);
	const find = id => { for (let node = id; node; node = parents.get(node)) { const held = scopes.get(node)?.get(id.name); if (held) return held; } return null; };
	const named = node => { const above = parents.get(node); return !(above?.type === 'MemberExpression' && above.property === node && !above.computed || above?.type === 'Property' && above.key === node && !above.computed && !above.shorthand); };
	const calls = [], walks = [], propNodes = [];
	const collect = node => {
		if (node.type === 'Identifier' && named(node)) { const held = find(node); if (held) { held.refs.push(node); bindings.set(node, held); } }
		if (node.type === 'CallExpression') calls.push(node);
		if (node.type === 'ForOfStatement' && node.left.type === 'VariableDeclaration') walks.push([node.right, node.left.declarations[0].id]);
		if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && WALKS.test(node.callee.property.name) && FUNCTION.test(node.arguments[0]?.type) && node.arguments[0].params[0]) walks.push([node.callee.object, node.arguments[0].params[0]]);
		if (node.type === 'Property' && !node.computed) { const name = String(node.key.name ?? node.key.value ?? ''); if (!labels.has(name) && !SHOWN.test(name)) propNodes.push([name, node.value]); }
		children(node).forEach(collect);
	};
	collect(tree);
	const called = node => node.callee.type === 'Identifier' ? bindings.get(node.callee)?.fn : null;
	const held = param => param?.type === 'AssignmentPattern' ? held(param.left) : param?.type === 'Identifier' ? find(param) : null;
	const written = node => node.type === 'Literal' ? String(node.value) : node.type === 'BinaryExpression' ? written(node.left) + written(node.right) : node.type === 'TemplateLiteral' ? node.quasis.map(quasi => quasi.value.cooked).join('\u0001') : '\u0001';
	const joined = (before, mark) => {
		if (/(?:aria-label|aria-description|title|placeholder|alt|data-tip)="[^"]*$/.test(before) || /<[^<>]+>\s*$/.test(before)) return mark('shown'), true;
		return /<\/?$|=["']?$|[-_#./]$/.test(before) && (mark('key'), true);
	};
	const plain = fn => {
		let made = fn?.body?.type === 'BlockStatement' ? fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement' && fn.body.body[0].argument : fn?.body;
		while (made?.type === 'CallExpression') made = made.callee.type === 'MemberExpression' && /^(replace|replaceAll|trim)$/.test(made.callee.property.name) ? made.callee.object : made.callee.name === 'String' ? made.arguments[0] : null;
		while (/^(ConditionalExpression|LogicalExpression)$/.test(made?.type)) made = made.type === 'LogicalExpression' ? made.left : made.alternate;
		return made?.type === 'Identifier' && made.name === fn.params[0]?.name;
	};
	const end = (node, mark, from = node) => {
		const above = parents.get(node);
		if (!above) return;
		switch (above.type) {
			case 'BinaryExpression':
				if (above.operator === '+') return above.right === node && joined(written(above.left), mark) || end(above, mark);
				if (/^[=!]==?$/.test(above.operator)) { const other = above.left === node ? above.right : above.left; if (!(other.type === 'Literal' && !other.value) && other.name !== 'undefined' && other.type !== 'UnaryExpression' && !reads(other)) mark('key'); }
				if (above.operator === 'in' && above.left === node) mark('key');
				return;
			case 'TemplateLiteral': return joined(above.quasis.slice(0, above.expressions.indexOf(node) + 1).map(quasi => quasi.value.cooked).join('\u0001'), mark) || end(above, mark);
			case 'LogicalExpression': case 'SequenceExpression': return end(above, mark);
			case 'ConditionalExpression': if (above.test !== node) end(above, mark); return;
			case 'VariableDeclarator': if (above.init === node && above.id.type === 'Identifier') mark(find(above.id)); return;
			case 'ArrowFunctionExpression': case 'ReturnStatement': {
				if (above.type === 'ArrowFunctionExpression' && above.body !== node) return;
				let fn = above;
				while (fn && !FUNCTION.test(fn.type)) fn = parents.get(fn);
				const method = parents.get(fn);
				return mark(owners.get(fn) || (method?.type === 'Property' && /(label|words|title)$/i.test(method.key.name || '') ? 'shown' : 'kept'));
			}
			case 'SwitchStatement': if (above.discriminant === node) mark('key'); return;
			case 'MemberExpression': {
				if (above.property === node) { if (!above.computed) return;
					const table = above.object.type === 'Identifier' && above.property === from ? bindings.get(above.object) : null;
					mark(table?.init?.type === 'ObjectExpression' && table.init.properties.every(row => row.type === 'Property' && !row.computed) ? {table} : 'key'); return;
				}
				const call = parents.get(above);
				if (call?.type === 'CallExpression' && call.callee === above) {
					if (/^(toLowerCase|toUpperCase|trim|slice|replace|concat)$/.test(above.property.name)) return end(call, mark);
					if (/^(startsWith|endsWith|includes|match|split|indexOf)$/.test(above.property.name)) mark('key');
				}
				return;
			}
			case 'Property': if (above.value === node && !parents.get(parents.get(above))?.params) { const name = String(above.key.name ?? above.key.value ?? ''); if (labels.has(name) || SHOWN.test(name)) mark('shown'); else { mark('kept'); mark({asked: name}); } } return;
			case 'AssignmentExpression': if (above.right === node) { const name = nameOf(above.left); if (SHOWN.test(name) || /^(tip|switchLabel)$/.test(name)) mark('shown'); else mark(above.left.type === 'MemberExpression' ? 'key' : above.operator === '=' && bindings.get(above.left) || 'kept'); } return;
			case 'CallExpression': case 'NewExpression': {
				const at = above.arguments.indexOf(node);
				if (at < 0) return;
				const name = nameOf(above.callee), first = above.arguments[0];
				if (above.type === 'NewExpression') return mark('kept');
				if (/^String$|escape/i.test(name) || at === 0 && plain(called(above))) return end(above, mark);
				if (name === 'setAttribute' || name === 'attr') return mark(at === 1 && labels.has(first.value) ? 'shown' : at === 1 && first.type !== 'Literal' ? 'kept' : 'key');
				if (at === 2 && /^(div|span|button|p|h[1-6]|label|a|li|td|th|summary|legend|option|small|strong|b)$/.test(first?.value ?? '')) return mark('shown');
				if (looks.test(name)) return mark(at || /^(warn|error|log|info|debug|mark)$/.test(name) ? 'kept' : 'key');
				const param = held(called(above)?.params[at]);
				return mark(param ? param : 'kept');
			}
		}
	};
	const owners = new Map(), all = new Set(bindings.values()), marks = new Map();
	for (const item of [...all]) for (const [kind, held] of [['fn', item.fn], ['values', item.init?.type === 'ObjectExpression' && item.init]]) if (held) {
		const given = {refs: [], key: false, shown: false, given: held, from: item, kind};
		if (kind === 'fn') owners.set(held, given); else if (!held.properties.every(row => row.type === 'Property' && !row.computed)) continue;
		all.add(given);
	}
	for (const item of all) { const list = []; 
		if (item.given) for (const ref of item.from.refs) {
			const above = parents.get(ref);
			if (above?.id === ref) continue;
			const asked = item.kind === 'fn' ? above?.type === 'CallExpression' && above.callee === ref : above?.type === 'MemberExpression' && above.object === ref;
			if (asked) end(above, value => list.push(value)); else list.push('kept');
		}
		for (const ref of item.refs) end(ref, value => list.push(value));
		marks.set(item, list);
	}
	for (let more = true; more;) {
		more = false;
		for (const [item, list] of marks) for (const value of list) for (const kind of ['key', 'shown', 'kept'])
			if ((value === kind || value?.[kind] === true) && !item[kind]) item[kind] = more = true;
		for (const [item, list] of marks) for (const value of list) for (const name of value?.asked ? [value.asked] : value?.names || []) if (!(item.names ||= new Set()).has(name)) { item.names.add(name); more = true; }
		if (!more) for (const [item, list] of marks) if (!item.key && !item.shown && list.some(value => value.table)) item.key = more = true;
	}
	const keys = new Set();
	for (const [item, list] of marks) for (const {table} of list) if (table && !item.key) {
		for (const row of table.init.properties) keys.add(row.key);
		for (const ref of table.refs) { const above = parents.get(ref); if (above?.type === 'MemberExpression' && above.object === ref && !above.computed) keys.add(above.property); }
	}
	const settle = (node, item) => {
		if (!node || !item) return;
		if (node.type === 'ConditionalExpression') { settle(node.consequent, item); settle(node.alternate, item); return; }
		if (node.type === 'LogicalExpression') { settle(node.left, item); settle(node.right, item); return; }
		if (!/^(Literal|TemplateLiteral|BinaryExpression)$/.test(node.type)) return;
		if (item.key) fate.set(node, item.shown ? 'both' : 'key'); else if (item.shown && !item.kept && !fate.has(node)) fate.set(node, 'shown');
	};
	for (const node of calls) { const fn = called(node); if (fn) node.arguments.forEach((item, at) => settle(item, held(fn.params[at]))); }
	const give = (fn, node) => { if (!node) return; if (node.type === 'ReturnStatement') return settle(node.argument, fn); if (!FUNCTION.test(node.type)) children(node).forEach(item => give(fn, item)); };
	for (const item of all) if (item.kind === 'values') item.given.properties.forEach(row => settle(row.value, item));
		else if (item.kind === 'fn') item.given.body.type === 'BlockStatement' ? give(item, item.given.body) : settle(item.given.body, item);
	for (const item of all) if (item.init && !item.fn) settle(item.init, item);
	for (const [from, to] of walks) {
		let list = from;
		while (list?.type === 'CallExpression' && list.callee.type === 'MemberExpression' && /^(filter|slice|concat|entries)$/.test(list.callee.property.name)) list = list.callee.property.name === 'entries' ? null : list.callee.object;
		if (list?.type === 'Identifier') list = bindings.get(list)?.init;
		if (list?.type !== 'ArrayExpression') continue;
		for (const row of list.elements.flatMap(item => item?.type === 'ConditionalExpression' ? [item.consequent, item.alternate] : [item])) {
			if (to.type === 'Identifier') settle(row, find(to));
			else if (to.type === 'ArrayPattern' && row?.type === 'ArrayExpression') to.elements.forEach((item, at) => settle(row.elements[at], held(item)));
		}
	}
	const namedItems = [...all].filter(item => item.names);
	return {fate, keys, namedItems, propNodes};
}

export function applyWordFlowMatched(base, matched, {children}) {
	const fate = new Map(base.fate);
	const keep = (node, names) => {
		if (node?.type === 'ConditionalExpression') { keep(node.consequent, names); keep(node.alternate, names); }
		else if (node?.type === 'LogicalExpression') { keep(node.left, names); keep(node.right, names); }
		else if (node?.type === 'Literal' && [...names].some(name => matched.has(name + '\0' + node.value))) fate.set(node, 'key');
	};
	const keepOne = (node, name) => {
		if (node?.type === 'ConditionalExpression') { keepOne(node.consequent, name); keepOne(node.alternate, name); }
		else if (node?.type === 'LogicalExpression') { keepOne(node.left, name); keepOne(node.right, name); }
		else if (node?.type === 'Literal' && matched.has(name + '\0' + node.value)) fate.set(node, 'key');
	};
	const handed = (fn, node, names) => { if (!node) return; if (node.type === 'ReturnStatement') return keep(node.argument, names); if (!FUNCTION.test(node.type)) children(node).forEach(item => handed(fn, item, names)); };
	for (const item of base.namedItems) {
		if (item.init && !item.fn) keep(item.init, item.names);
		if (item.kind === 'values') item.given.properties.forEach(row => keep(row.value, item.names));
		if (item.kind === 'fn') item.given.body.type === 'BlockStatement' ? handed(item, item.given.body, item.names) : keep(item.given.body, item.names);
	}
	for (const [name, value] of base.propNodes) keepOne(value, name);
	return {fate, keys: base.keys};
}

export function wordFlow(tree, {nameOf, children, labels, looks, reads, matched = new Set()}) {
	return applyWordFlowMatched(wordFlowBase(tree, {nameOf, children, labels, looks, reads}), matched, {children});
}
