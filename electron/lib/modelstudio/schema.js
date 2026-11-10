'use strict';
/* A small JSON-Schema subset validator (draft-07 keywords only: type, enum, const, pattern, min/max Length/Items/imum,
 * items, properties, required, additionalProperties, anyOf, oneOf, $ref to #/definitions/*). No dependency: it runs in
 * the Electron main process and in the unit tests. Unknown keywords are ignored; unknown *properties* are rejected
 * wherever a schema says additionalProperties:false (every IPC request schema does). */

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function resolve(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) throw new Error('unsupported $ref ' + ref);
  let node = root;
  for (const part of ref.slice(2).split('/')) { if (!node || typeof node !== 'object' || !own(node, part)) throw new Error('bad $ref ' + ref); node = node[part]; }
  return node;
}

function walk(schema, value, at, root, errs, depth) {
  if (depth > 32) { errs.push(at + ': nesting too deep'); return; }
  if (schema === true || schema === undefined) return;
  if (schema === false) { errs.push(at + ': not allowed'); return; }
  if (schema.$ref) return walk(resolve(root, schema.$ref), value, at, root, errs, depth + 1);
  const t = typeOf(value);
  if (schema.type) {
    const want = Array.isArray(schema.type) ? schema.type : [schema.type];
    const okType = want.some((w) => w === t || (w === 'number' && t === 'integer'));
    if (!okType) { errs.push(at + ': expected ' + want.join('|') + ', got ' + t); return; }
  }
  if (own(schema, 'const') && JSON.stringify(schema.const) !== JSON.stringify(value)) errs.push(at + ': must equal ' + JSON.stringify(schema.const));
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(at + ': must be one of ' + schema.enum.map((e) => JSON.stringify(e)).join(', '));
  if (t === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) errs.push(at + ': shorter than ' + schema.minLength);
    if (schema.maxLength != null && value.length > schema.maxLength) errs.push(at + ': longer than ' + schema.maxLength);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(at + ': does not match ' + schema.pattern);
  }
  if (t === 'number' || t === 'integer') {
    if (schema.minimum != null && value < schema.minimum) errs.push(at + ': below ' + schema.minimum);
    if (schema.maximum != null && value > schema.maximum) errs.push(at + ': above ' + schema.maximum);
  }
  if (t === 'array') {
    if (schema.minItems != null && value.length < schema.minItems) errs.push(at + ': fewer than ' + schema.minItems + ' items');
    if (schema.maxItems != null && value.length > schema.maxItems) errs.push(at + ': more than ' + schema.maxItems + ' items');
    if (schema.items) value.forEach((v, i) => walk(schema.items, v, at + '[' + i + ']', root, errs, depth + 1));
  }
  if (t === 'object') {
    const props = schema.properties || {};
    for (const k of schema.required || []) if (!own(value, k)) errs.push(at + '.' + k + ': required');
    for (const k of Object.keys(value)) {
      if (own(props, k)) walk(props[k], value[k], at + '.' + k, root, errs, depth + 1);
      else if (schema.additionalProperties === false) errs.push(at + '.' + k + ': unknown property');
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') walk(schema.additionalProperties, value[k], at + '.' + k, root, errs, depth + 1);
    }
  }
  if (schema.anyOf && !schema.anyOf.some((s) => { const e = []; walk(s, value, at, root, e, depth + 1); return !e.length; })) errs.push(at + ': matches none of the allowed shapes');
  if (schema.oneOf) {
    const n = schema.oneOf.filter((s) => { const e = []; walk(s, value, at, root, e, depth + 1); return !e.length; }).length;
    if (n !== 1) errs.push(at + ': must match exactly one allowed shape (matches ' + n + ')');
  }
}

function validate(schema, value) { const errs = []; walk(schema, value, '$', schema, errs, 0); return errs; }
function assertValid(schema, value, label) {
  const errs = validate(schema, value);
  if (errs.length) { const e = new Error((label || 'value') + ' is invalid: ' + errs.slice(0, 5).join('; ')); e.code = 'SCHEMA_INVALID'; e.errors = errs; throw e; }
  return value;
}

module.exports = { validate, assertValid, typeOf };
