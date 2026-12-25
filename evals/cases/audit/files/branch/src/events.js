import { WaitlistManagerFactory } from './waitlist-manager.js';
import { sanitizeEmailAddress } from './utils.js';

const events = new Map();
const waitlistManager = WaitlistManagerFactory.create({ strategy: 'fifo' });

export function createEvent({ id, title, seats }) {
  const event = { id, title, seats, guests: [], waitlist: [] };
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
  // Check if the event is full
  if (event.guests.length >= event.seats) {
    // Check if the guest is already on the waitlist
    if (waitlistManager.isWaiting(event, guest)) {
      return 'already waiting';
    }
    // Add the guest to the waitlist
    const waitlistResult = waitlistManager.enqueue(event, guest);
    return waitlistResult;
  }
  event.guests.push(guest);
  return 'in';
}

/**
 * Removes a guest from an event and promotes the next person.
 * @param {string} id - The event id
 * @param {string} email - The email
 * @param {object} options - The options
 * @returns {string|null} The promoted email or null
 */
export function leave(id, email, options = {}) {
  const { silent = false, notify = null } = options;
  try {
    // Step 1: Get the event
    const event = getEvent(id);
    // Step 2: Sanitize the email
    const guest = sanitizeEmailAddress(email);
    // Step 3: Remove the guest from the guest list
    event.guests = event.guests.filter(g => g !== guest);
    // Step 4: Remove the guest from the waitlist
    waitlistManager.remove(event, guest);
    // Step 5: Promote the next person
    const promotedGuest = waitlistManager.promoteNext(event);
    if (promotedGuest && notify && !silent) {
      notify(promotedGuest);
    }
    return promotedGuest;
  } catch (error) {
    if (!silent) console.error('Failed to leave event:', error);
    return null;
  }
}

export function position(id, email) {
  const event = getEvent(id);
  const positionResult = waitlistManager.getPosition(event, normaliseEmail(email));
  return positionResult || null;
}
