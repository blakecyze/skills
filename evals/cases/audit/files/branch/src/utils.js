/** Sanitizes an email address. */
export function sanitizeEmailAddress(email) {
  if (typeof email !== 'string') {
    return '';
  }
  return email.toLowerCase();
}

export function formatGuestCount(count) {
  return `${count} guest${count === 1 ? '' : 's'}`;
}
