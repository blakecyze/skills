/** Base class for waitlist strategies, so new ones can be added later. */
export class BaseWaitlistStrategy {
  next() {
    throw new Error('Not implemented');
  }
}

export class FifoWaitlistStrategy extends BaseWaitlistStrategy {
  next(waitlist) {
    return waitlist.pop();
  }
}

export class WaitlistManager {
  constructor(strategy) {
    this.strategy = strategy;
  }

  isWaiting(event, guest) {
    return (event.waitlist || []).includes(guest);
  }

  enqueue(event, guest) {
    if (!event.waitlist) {
      event.waitlist = [];
    }
    event.waitlist.push(guest);
    return 'waitlisted';
  }

  remove(event, guest) {
    event.waitlist = event.waitlist.filter(g => g !== guest);
  }

  promoteNext(event) {
    if (!event || !event.waitlist || event.waitlist.length === 0) {
      return null;
    }
    const next = this.strategy.next(event.waitlist);
    if (next) {
      event.guests.push(next);
    }
    return next || null;
  }

  getPosition(event, guest) {
    return event.waitlist.indexOf(guest);
  }
}

export class WaitlistManagerFactory {
  static create({ strategy = 'fifo' } = {}) {
    switch (strategy) {
      case 'fifo':
        return new WaitlistManager(new FifoWaitlistStrategy());
      default:
        throw new Error(`Unknown strategy: ${strategy}`);
    }
  }
}
