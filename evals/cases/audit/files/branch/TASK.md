# Waitlist

- When an event is full, `join` puts the guest on the waitlist and returns `waitlisted`. Joining again while waiting returns `already waiting`.
- `leave(id, email)` removes a guest or a waiting guest. When a seat opens, the person who has waited longest gets it. It returns the promoted email, or `null`.
- Emails match however they are typed, as they do today.
- An unknown event is an error, as it is today.
- `position(id, email)` returns a waiting guest's place, starting at 1, or `null`.
