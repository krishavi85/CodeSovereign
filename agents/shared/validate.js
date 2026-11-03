'use strict';
/* Small JSON-schema subset for tool arguments: object/string/number/integer/boolean/array, enum, required, minLength/maxLength,
 * minimum/maximum, items, additionalProperties (false unless the schema says otherwise). Small models often send numbers and
 * booleans as strings, so those are coerced when the schema asks for them. Returns {ok, errors, value}. */

function check(schema, v, p, errors) {
  if (!schema || typeof schema !== 'object') return v;
  const t = schema.type;
  if (v === undefined || v === null) { errors.push(p + ': missing'); return v; }
  if (t === 'string') {
    if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
    if (typeof v !== 'string') { errors.push(p + ': expected string'); return v; }
    if (schema.minLength != null && v.length < schema.minLength) errors.push(p + ': shorter than ' + schema.minLength);
    if (schema.maxLength != null && v.length > schema.maxLength) errors.push(p + ': longer than ' + schema.maxLength);
  } else if (t === 'number' || t === 'integer') {
    if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) v = Number(v);
    if (typeof v !== 'number' || !isFinite(v)) { errors.push(p + ': expected ' + t); return v; }
    if (t === 'integer' && !Number.isInteger(v)) errors.push(p + ': expected integer');
    if (schema.minimum != null && v < schema.minimum) errors.push(p + ': below ' + schema.minimum);
    if (schema.maximum != null && v > schema.maximum) errors.push(p + ': above ' + schema.maximum);
  } else if (t === 'boolean') {
    if (v === 'true') v = true; else if (v === 'false') v = false;
    if (typeof v !== 'boolean') errors.push(p + ': expected boolean');
  } else if (t === 'array') {
    if (!Array.isArray(v)) { errors.push(p + ': expected array'); return v; }
    if (schema.maxItems != null && v.length > schema.maxItems) errors.push(p + ': more than ' + schema.maxItems + ' items');
    if (schema.items) v = v.map((x, i) => check(schema.items, x, p + '[' + i + ']', errors));
  } else if (t === 'object') {
    if (typeof v !== 'object' || Array.isArray(v)) { errors.push(p + ': expected object'); return v; }
    const props = schema.properties || {};
    const out = {};
    for (const k of Object.keys(v)) {
      if (props[k]) out[k] = check(props[k], v[k], p ? p + '.' + k : k, errors);
      else if (schema.additionalProperties === true) out[k] = v[k];
      else errors.push((p ? p + '.' : '') + k + ': unexpected argument');
    }
    for (const k of schema.required || []) if (!(k in v) || v[k] === undefined || v[k] === null) errors.push((p ? p + '.' : '') + k + ': required');
    return out;
  }
  if (schema.enum && schema.enum.indexOf(v) < 0) errors.push(p + ': must be one of ' + schema.enum.join(', '));
  return v;
}

function validate(schema, value) {
  const errors = [];
  const v = check(schema || { type: 'object', properties: {} }, value === undefined ? {} : value, '', errors);
  return { ok: errors.length === 0, errors, value: v };
}

module.exports = { validate };
