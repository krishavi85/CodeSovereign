'use strict';
/* Message origins for SovereignClaw (M3.13 phase 3). The origin of a message is assigned by the code path that received it, from the credential or the stored event
 * source, never from message text, a request body or an event payload. Only the owner's own control credential yields 'direct' (shared runtime, route
 * /v1/sessions/:id/messages); nothing in this file can produce it, so no Claw channel (gateway client, Telegram, webhook, schedule, delegation) can register as the owner.
 *   gateway client message  -> relayed  (channel api:<client>)
 *   Telegram message        -> relayed  (channel telegram)
 *   webhook delivery        -> webhook  (channel webhook:<id>)
 *   scheduled job           -> schedule (channel schedule:<id>)
 *   internal delegation     -> specialist (event emitted by the agent itself)
 *   control-API event       -> unscoped
 *   anything else           -> unspecified (fails closed) */
const KINDS = ['relayed', 'webhook', 'schedule', 'specialist', 'unscoped', 'unspecified'];
const channelOf = (s) => String(s).slice(0, 80);

function relayed(channel) { return { kind: 'relayed', channel: channelOf(channel) }; }

function fromEventSource(source) {
  const s = String(source == null ? '' : source);
  const i = s.indexOf(':'), head = i < 0 ? s : s.slice(0, i), rest = i < 0 ? '' : s.slice(i + 1);
  if (head === 'webhook' && rest) return { kind: 'webhook', channel: channelOf(s) };
  if (head === 'schedule' && rest) return { kind: 'schedule', channel: channelOf(s) };
  if (head === 'channel' && rest) return { kind: 'relayed', channel: channelOf(rest) };
  if (s === 'agent') return { kind: 'specialist', channel: 'agent' };
  if (s === 'api') return { kind: 'unscoped', channel: 'api' };
  return { kind: 'unspecified', channel: channelOf(s || 'unknown') };
}

module.exports = { KINDS, relayed, fromEventSource };
