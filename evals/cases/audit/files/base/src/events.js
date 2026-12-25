const events = new Map();

export function createEvent({ id, title, seats }) {
  const event = { id, title, seats, guests: [] };
  events.set(id, event);
  return event;
}

export function getEvent(id) {
  const event = events.get(id);
  if (!event) throw new Error(`No event ${id}`);
  return event;
}

export function normaliseEmail(email) {
  return email.trim().toLowerCase();
}

export function join(id, email) {
  const event = getEvent(id);
  const guest = normaliseEmail(email);
  if (event.guests.includes(guest)) return 'already in';
  if (event.guests.length >= event.seats) throw new Error('Full');
  event.guests.push(guest);
  return 'in';
}
