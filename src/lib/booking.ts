import { BOOKINGS, MAX_DURATION, DAY_MINUTES, type Booking } from '@/config/rooms';
import { formatTime } from './clock';

// formatTime moved to clock.ts so server code can use it without the @ alias.
export { formatTime };

/** Machine-readable outcome passed to the explanation assistant. */
export type ReasonCode = 'free' | 'room-blocked' | 'bad-interval' | 'in-the-past' | 'over-limit' | 'clash';

export interface CheckResult {
  available: boolean;
  reason: string | null;
  conflicts: Booking[];
  code: ReasonCode;
}

function isWholeNumber(n: number): boolean {
  return Number.isFinite(n) && Number.isInteger(n);
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  // start-inclusive, end-exclusive; touching endpoints are OK
  // [aStart, aEnd) overlaps [bStart, bEnd) iff aStart < bEnd && bStart < aEnd
  return aStart < bEnd && bStart < aEnd;
}

export function checkAvailability(
  roomId: string,
  roomBlocked: boolean,
  start: number,
  end: number,
  currentTime: number,
): CheckResult {
  return evaluateAvailability(BOOKINGS, roomId, roomBlocked, start, end, currentTime);
}

export function evaluateAvailability(
  bookings: readonly Booking[],
  roomId: string,
  roomBlocked: boolean,
  start: number,
  end: number,
  currentTime: number,
): CheckResult {
  const roomBookings = bookings.filter((b) => b.roomId === roomId);
  const reject = (reason: string, code: ReasonCode): CheckResult => ({ available: false, reason, conflicts: [], code });

  // AC3: blocked room
  if (roomBlocked) {
    return reject('This room is currently blocked and cannot be booked.', 'room-blocked');
  }

  // AC1: whole minutes, 0 <= start < end <= 1440, start > currentTime
  if (!isWholeNumber(start) || !isWholeNumber(end)) {
    return reject('Start and end times must be whole minutes.', 'bad-interval');
  }

  if (start < 0 || end > DAY_MINUTES) {
    return reject('Times must be within the day (0 to 1440 minutes).', 'bad-interval');
  }

  if (start >= end) {
    return reject('Start time must be before end time.', 'bad-interval');
  }

  if (start <= currentTime) {
    return reject('Start time must be strictly after the current time.', 'in-the-past');
  }

  // AC2: duration over 120 (Issue #1: state the excess and the latest allowed end)
  if (end - start > MAX_DURATION) {
    const excess = end - start - MAX_DURATION;
    return reject(
      `Too long: ${end - start} minutes requested, ${MAX_DURATION} allowed. ` +
        `Shorten it by ${excess} minute${excess === 1 ? '' : 's'} - with this start, end at ${formatTime(start + MAX_DURATION)} at the latest.`,
      'over-limit',
    );
  }

  // AC4: overlap with existing bookings (touching endpoints allowed)
  const conflicts = roomBookings.filter((b) => overlaps(start, end, b.start, b.end));

  if (conflicts.length > 0) {
    const labels = conflicts
      .map((c) => `${formatTime(c.start)}\u2013${formatTime(c.end)}`)
      .join(', ');
    return { available: false, reason: `Conflicts with existing booking (${labels}).`, conflicts, code: 'clash' };
  }

  return {
    available: true,
    reason: null,
    conflicts: [],
    code: 'free',
  };
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}
