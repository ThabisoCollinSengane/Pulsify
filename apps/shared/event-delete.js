// Deleting an event, the same way on the organiser, business and admin dashboards (DELETE /api/events/:id).
// Asks first, says what happens to other people's tickets, and returns { done, msg } ('' msg = the person said no).
async function pulsefyDeleteEvent(id, name, token, sure) {
  if (!sure && !confirm('Delete "' + name + '"?\n\nIts Community post, likes, photos and your own ticket go too. This can\'t be undone.')) return { done: false, msg: '' };
  const go = async cancel => {
    const r = await fetch('/api/events/' + encodeURIComponent(id) + (cancel ? '?cancel=1' : ''), { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    return { r, d: await r.json().catch(() => ({})) };
  };
  try {
    let { r, d } = await go(false);
    if (r.status === 409 && d.code === 'has_tickets') {
      if (sure) return { done: false, tickets: true, msg: 'Other people have tickets.' };   // deleting many: this one is asked on its own
      const n = d.tickets === 1 ? '1 person has a ticket' : d.tickets + ' people have tickets';
      if (!confirm(d.past ? n + ' for this event.\n\nTake it off the list? Their tickets stay in their history.'
        : n + ' for this event.\n\nCancel the event? It comes off Pulsefy and they are told it won\'t happen.')) return { done: false, msg: '' };
      ({ r, d } = await go(true));
    }
    if (!r.ok) return { done: false, msg: d.error || 'Could not delete it. Try again.' };
    return { done: true, msg: d.cancelled ? 'Event removed' : 'Event deleted' };
  } catch (e) { return { done: false, msg: 'Could not reach Pulsefy. Check your signal and try again.' }; }
}
