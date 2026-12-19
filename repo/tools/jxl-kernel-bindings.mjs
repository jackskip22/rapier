// SPDX-License-Identifier: AGPL-3.0-only
export function lexicalBindings(ast) {
  const scopes = new WeakMap(), declared = new WeakMap();
  const scope = (parent, kind = 'block', owner = null) => {
    const value = {parent, kind, owner, names: new Map()};
    value.vars = kind === 'program' || kind === 'function' ? value : parent.vars;
    return value;
  };
  const lookup = (from, name) => { for (let at = from; at; at = at.parent) if (at.names.has(name)) return at.names.get(name); };
  const key = p => !p.computed && p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' ? p.key.value : null;
  const bind = (pattern, value, at, target = at, path = [], unknown = false, declaration = pattern) => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') {
      let binding = target.names.get(pattern.name);
      if (!binding && target.kind === 'function' && target.parent.kind === 'parameters') {
        const parameter = target.parent.names.get(pattern.name);
        if (target.parent.expressions) unknown ||= !!parameter;
        else binding = parameter;
      }
      if (!binding) binding = {name: pattern.name, scope: target, values: [], declarations: [], unknown: false, written: false};
      target.names.set(pattern.name, binding); declared.set(pattern, binding); scopes.set(pattern, at);
      binding.unknown ||= unknown;
      if (value) binding.values.push({value, path});
      if (declaration) binding.declarations.push(declaration);
      return binding;
    }
    if (pattern.type === 'AssignmentPattern') return bind(pattern.left, value, at, target, path, true, declaration);
    if (pattern.type === 'RestElement') return bind(pattern.argument, null, at, target, [], true, declaration);
    if (pattern.type === 'ArrayPattern') { for (const item of pattern.elements) bind(item, null, at, target, [], true, declaration); return; }
    if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) {
      if (p.type === 'RestElement') bind(p.argument, null, at, target, [], true, declaration);
      else bind(p.value, value, at, target, [...path, key(p)], unknown, declaration);
    }
  };
  const forEachChild = (node, fn) => {
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      const v = node[k];
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const c = v[i]; if (c && typeof c.type === 'string') fn(c); } }
      else if (typeof v.type === 'string') fn(v);
    }
  };
  const parameterExpression = node => {
    if (node.type === 'AssignmentPattern' || node.type === 'Property' && node.computed) return true;
    let found = false;
    forEachChild(node, c => { if (!found && parameterExpression(c)) found = true; });
    return found;
  };
  const visit = (node, at) => {
    if (!node || typeof node.type !== 'string') return;
    scopes.set(node, at);
    if (/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) {
      if (node.type === 'FunctionDeclaration' && node.id) bind(node.id, null, at, at, [], true, node);
      if (node.type === 'FunctionExpression' && node.id) {
        at = scope(at, 'function-name', node); bind(node.id, null, at, at, [], true, node);
      }
      const parameters = scope(at, 'parameters', node);
      parameters.expressions = node.params.some(parameterExpression);
      for (const p of node.params) { bind(p, null, parameters, parameters, [], true); visit(p, parameters); }
      if (node.body.type === 'BlockStatement') {
        const body = scope(parameters, 'function', node); scopes.set(node.body, body);
        for (const statement of node.body.body) visit(statement, body);
      } else visit(node.body, parameters);
      return;
    }
    if (node.type === 'SwitchStatement') {
      visit(node.discriminant, at);
      const cases = scope(at, 'block', node);
      for (const item of node.cases) visit(item, cases);
      return;
    }
    if (node.type === 'BlockStatement' || node.type === 'StaticBlock' || node.type === 'ForStatement' || node.type === 'ForOfStatement' || node.type === 'ForInStatement')
      scopes.set(node, at = scope(at, node.type === 'StaticBlock' ? 'function' : 'block', node));
    if (node.type === 'CatchClause') {
      scopes.set(node, at = scope(at, 'block', node)); bind(node.param, null, at, at, [], true);
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.type === 'ClassDeclaration' && node.id) bind(node.id, null, at, at, [], true, node);
      scopes.set(node, at = scope(at, 'class', node));
      if (node.id) bind(node.id, null, at, at, [], true, node);
    }
    if (node.type === 'VariableDeclaration') for (const d of node.declarations)
      bind(d.id, d.init, at, node.kind === 'var' ? at.vars : at, [], false, d);
    if (node.type === 'ImportDeclaration') for (const specifier of node.specifiers)
      bind(specifier.local, null, at, at, [], true, specifier);
    forEachChild(node, child => visit(child, at));
  };
  visit(ast, scope(null, 'program', ast));
  const binding = node => node?.type === 'Identifier' ? declared.get(node) ?? lookup(scopes.get(node), node.name) : undefined;
  const assigned = node => {
    if (!node) return;
    if (node.type === 'Identifier') { const held = binding(node); if (held) held.written = true; }
    else if (node.type === 'ObjectPattern') for (const p of node.properties) assigned(p.value ?? p.argument);
    else if (node.type === 'ArrayPattern') for (const p of node.elements) assigned(p);
    else if (node.type === 'AssignmentPattern' || node.type === 'RestElement') assigned(node.left ?? node.argument);
  };
  const writes = node => {
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') assigned(node.left ?? node.argument);
    if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
      if (node.left.type === 'VariableDeclaration') for (const d of node.left.declarations) assigned(d.id);
      else assigned(node.left);
    }
    forEachChild(node, writes);
  };
  writes(ast);
  return {binding, scope: node => scopes.get(node)};
}
